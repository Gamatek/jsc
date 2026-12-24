import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
    checkFile,
    compileFileAsync,
    getRuntimeSources,
    getToolchainInfo,
    queryAvailableTargets,
} from "../compiler.js";
import {
    BUILD_DIR_NAME,
    getProfile,
    loadUserConfig,
    resolveTarget,
} from "../config.js";
import {
    findProjectRoot,
    loadProject,
    resolveBuildOutput,
    scaffoldProject,
} from "../project.js";
import { getStandaloneRunOutputPath } from "../cache.js";
import { COMMAND_SPECS } from "./spec.js";
import { listExternalPlugins } from "./plugins.js";
import {
    createSpinner,
    formatBytes,
    formatCount,
    formatDisplayPath,
    formatDuration,
    headerLine,
    stepLine,
} from "./ui.js";

function pluralModules(count) {
    return `${count} ${count === 1 ? "module" : "modules"}`;
}

function hostTargetLabel() {
    const archMap = { x64: "x86_64", arm64: "aarch64", ia32: "x86" };
    const osMap = { win32: "windows", darwin: "macos", linux: "linux" };
    return `${archMap[process.arch] ?? process.arch}-${osMap[process.platform] ?? process.platform}`;
}

function resolveBuildPaths(opts) {
    let inputPath = opts.positional[0] ?? null;
    let outputPath = opts.outputPath;
    const target = resolveTarget(opts.target);

    if (!inputPath) {
        const project = loadProject();
        inputPath = project.entry;
        if (!outputPath) {
            outputPath = resolveBuildOutput(project.root, project.name, {
                release: opts.release,
                target,
            });
        }
    } else if (!outputPath) {
        const parsed = path.parse(path.resolve(inputPath));
        outputPath = resolveBuildOutput(process.cwd(), parsed.name, {
            release: opts.release,
            target,
        });
    }

    return { inputPath, outputPath, target };
}

export async function cmdBuild(opts, styler, version) {
    const { inputPath, outputPath, target } = resolveBuildPaths(opts);
    const profile = getProfile(opts.release);
    const optLevel = opts.optLevel ?? profile.optLevel;
    const strip = profile.strip;
    const showStatus = !opts.emitIR && !opts.quiet;

    if (showStatus) {
        const targetLabel = target ?? hostTargetLabel();
        headerLine(
            styler,
            version,
            `building for ${profile.dir} (${targetLabel})`,
        );
        process.stderr.write("\n");
    }

    const spinner = createSpinner(styler, { enabled: showStatus });
    let frontendDone = false;

    try {
        const result = await compileFileAsync({
            inputPath,
            outputPath,
            target: opts.target,
            emitIR: opts.emitIR,
            keepIR: opts.keepIR,
            strip,
            optLevel,
            nativeCpu: opts.nativeCpu,
            fastInt: opts.fastInt,
            onStage(stage, info) {
                if (!showStatus) return;
                if (stage === "frontend-done") {
                    frontendDone = true;
                    const feMs =
                        info.bundleMs + info.analyzeMs + info.codegenMs;
                    if (opts.verbose >= 1) {
                        stepLine(
                            styler,
                            `${"bundle".padEnd(9)} ${pluralModules(info.moduleCount).padEnd(28)} ${styler.dim(formatDuration(info.bundleMs))}`,
                        );
                        stepLine(
                            styler,
                            `${"analyze".padEnd(9)} ${"0 errors".padEnd(28)} ${styler.dim(formatDuration(info.analyzeMs))}`,
                        );
                        const irMeta = `${formatBytes(info.irBytes)} IR (${formatCount(info.irLines)} lines)`;
                        stepLine(
                            styler,
                            `${"codegen".padEnd(9)} ${irMeta.padEnd(28)} ${styler.dim(formatDuration(info.codegenMs))}`,
                        );
                    } else {
                        stepLine(
                            styler,
                            `${pluralModules(info.moduleCount)} compiled ${styler.dim(`(${formatDuration(feMs)})`)}`,
                        );
                    }
                } else if (stage === "link") {
                    spinner.start(`linking with ${info.linkLabel}...`);
                }
            },
        });

        if (opts.emitIR) {
            process.stdout.write(result.ir);
            return result;
        }

        if (showStatus) {
            const t = result.timings;
            const displayOutput = formatDisplayPath(result.outputPath);
            const metaTags = [profile.dir, ...(strip ? ["stripped"] : [])].join(
                " · ",
            );
            if (result.cached) {
                stepLine(
                    styler,
                    `${pluralModules(result.moduleCount)} up to date ${styler.dim("(cached)")}`,
                );
            } else {
                const toolStr =
                    result.toolchain === "zig" ? "zig cc" : result.toolchain;
                const linkLabel = `${toolStr} -${optLevel}${strip ? " -s" : ""}`;
                if (opts.verbose >= 1) {
                    spinner.succeed(
                        `${"link".padEnd(9)} ${linkLabel.padEnd(28)} ${styler.dim(formatDuration(t.linkMs))}`,
                    );
                } else {
                    spinner.succeed(
                        `linked with ${linkLabel} ${styler.dim(`(${formatDuration(t.linkMs)})`)}`,
                    );
                }
            }

            process.stderr.write("\n");
            process.stderr.write(
                `  ${styler.cyan(displayOutput)}   ${styler.bold(formatBytes(result.binaryBytes))} ${styler.dim(`│ ${metaTags}`)}\n`,
            );
            if (result.irPath) {
                process.stderr.write(
                    `  ${styler.dim(`${formatDisplayPath(result.irPath)}   ${formatBytes(result.irBytes)} │ llvm ir`)}\n`,
                );
            }
            process.stderr.write("\n");
            const doneVerb = result.cached ? "finished" : "built";
            stepLine(
                styler,
                `${styler.bold(doneVerb)} ${styler.dim(`in ${formatDuration(t.totalMs)}`)}`,
            );
        }

        return result;
    } catch (err) {
        spinner.clear();
        if (showStatus && frontendDone) {
            process.stderr.write("\n");
        }
        throw err;
    }
}

export async function cmdRun(opts, styler, version) {
    const inputArg = opts.positional[0] ?? null;
    if (inputArg && !fs.existsSync(inputArg)) {
        throw new Error(`Cannot find file '${inputArg}'`);
    }
    const useTemp =
        Boolean(inputArg) && !opts.outputPath && !opts.keepIR && !opts.emitIR;

    if (!useTemp) {
        const result = await cmdBuild(opts, styler, version);
        if (opts.emitIR || !result?.outputPath) return result;
        if (!opts.quiet) {
            const suffix =
                opts.passArgs.length > 0 ? ` ${opts.passArgs.join(" ")}` : "";
            process.stderr.write(
                `  ${styler.accent("›")} ${styler.dim(`running ${formatDisplayPath(result.outputPath)}${suffix}`)}\n\n`,
            );
        }
        const runRes = spawnSync(result.outputPath, opts.passArgs, {
            stdio: "inherit",
        });
        process.exit(runRes.status ?? 0);
    }

    const profile = getProfile(opts.release);
    const optLevel = opts.optLevel ?? profile.optLevel;
    const strip = profile.strip;
    const target = resolveTarget(opts.target);
    const showStatus = !opts.quiet;
    const displayInput = formatDisplayPath(inputArg);
    const cachedOutput = getStandaloneRunOutputPath(inputArg, {
        optLevel,
        strip,
        target,
        nativeCpu: opts.nativeCpu,
        fastInt: opts.fastInt,
    });

    const spinner = createSpinner(styler, { enabled: showStatus, indent: "" });
    let spinnerStarted = false;

    let exitCode = 0;
    try {
        const result = await compileFileAsync({
            inputPath: inputArg,
            outputPath: cachedOutput,
            target: opts.target,
            strip,
            optLevel,
            nativeCpu: opts.nativeCpu,
            fastInt: opts.fastInt,
            onStage(stage, info) {
                if (!showStatus) return;
                if (stage === "bundle" && !spinnerStarted) {
                    spinnerStarted = true;
                    spinner.start(`compiling ${displayInput}...`);
                } else if (stage === "link") {
                    if (!spinnerStarted) {
                        spinnerStarted = true;
                        spinner.start(
                            `linking ${displayInput} (${info.linkLabel})...`,
                        );
                    } else {
                        spinner.update(
                            `linking ${displayInput} (${info.linkLabel})...`,
                        );
                    }
                }
            },
        });

        spinner.clear();

        if (showStatus && opts.verbose >= 1) {
            const modeTags = [
                result.cached ? "cached" : profile.dir,
                formatDuration(result.timings.totalMs),
            ].join(" · ");
            process.stderr.write(
                `${styler.jsBadge(" JSc ")} ${styler.dim(`running ${displayInput} (${modeTags})`)}\n`,
            );
        }

        const runRes = spawnSync(result.outputPath, opts.passArgs, {
            stdio: "inherit",
        });
        exitCode = runRes.status ?? 0;
    } catch (err) {
        spinner.clear();
        throw err;
    }

    process.exit(exitCode);
}

export function cmdCheck(opts, styler, version) {
    const inputPath = opts.positional[0] ?? loadProject().entry;
    const displayInput = formatDisplayPath(inputPath);
    if (!opts.quiet) {
        headerLine(styler, version, `checking ${displayInput}`);
        process.stderr.write("\n");
    }
    const res = checkFile(inputPath);
    if (!opts.quiet) {
        const t = res.timings;
        if (opts.verbose >= 1) {
            stepLine(
                styler,
                `${"bundle".padEnd(9)} ${pluralModules(res.moduleCount).padEnd(28)} ${styler.dim(formatDuration(t.bundleMs))}`,
            );
            stepLine(
                styler,
                `${"analyze".padEnd(9)} ${"0 errors".padEnd(28)} ${styler.dim(formatDuration(t.analyzeMs))}`,
            );
            const irMeta = `${formatBytes(res.irBytes)} IR (${formatCount(res.irLines)} lines)`;
            stepLine(
                styler,
                `${"codegen".padEnd(9)} ${irMeta.padEnd(28)} ${styler.dim(formatDuration(t.codegenMs))}`,
            );
            process.stderr.write("\n");
        } else {
            stepLine(styler, `${pluralModules(res.moduleCount)} · 0 errors`);
        }
        stepLine(
            styler,
            `${styler.bold("ok")} ${styler.dim(`in ${formatDuration(t.totalMs)}`)}`,
        );
    }
}

export function cmdInfo(styler, version) {
    const userCfg = loadUserConfig();
    const tc = getToolchainInfo(userCfg.toolchain);
    const targets = queryAvailableTargets();
    const runtimeFiles = getRuntimeSources();

    let projectLine = styler.dim("none (no package.json found)");
    try {
        const proj = loadProject();
        projectLine = `${styler.accent(proj.name)} ${styler.dim(`(${formatDisplayPath(proj.entry)})`)}`;
    } catch {
        // outside a project
    }

    const configLine =
        userCfg.sources.length > 0
            ? userCfg.sources.map((s) => formatDisplayPath(s)).join(", ")
            : styler.dim("none");

    headerLine(styler, version, "", process.stdout);
    console.log("");
    const rows = [
        [
            "Toolchain",
            tc
                ? `${styler.accent(tc.label)} ${styler.dim(tc.version)}`
                : styler.err("not found (install zig or clang)"),
        ],
        ["Host", targets.native],
        [
            "Runtime",
            `${runtimeFiles.length} C files ${styler.dim("(runtime/)")}`,
        ],
        ["Config", configLine],
        ["Project", projectLine],
    ];
    for (const [label, value] of rows) {
        console.log(`  ${styler.dim(label.padEnd(12))}${value}`);
    }
}

export function cmdList(styler) {
    console.log(styler.bold("Built-in commands:"));
    for (const cmd of COMMAND_SPECS) {
        const label = cmd.alias ? `${cmd.name}, ${cmd.alias}` : cmd.name;
        console.log(`  ${styler.accent(label.padEnd(14, " "))}${cmd.desc}`);
    }
    const plugins = listExternalPlugins();
    if (plugins.length > 0) {
        console.log(`\n${styler.bold("External plugins (PATH):")}`);
        for (const [name, fullPath] of plugins) {
            console.log(
                `  ${styler.accent(name.padEnd(14, " "))}${styler.dim(fullPath)}`,
            );
        }
    }
}

export function cmdTargets(styler) {
    const info = queryAvailableTargets();
    const userCfg = loadUserConfig();

    console.log(
        `${styler.bold("Host:")} ${styler.accent(info.native)} ${styler.dim(`(via ${info.source})`)}`,
    );

    const aliases = Object.entries(userCfg.targets);
    if (aliases.length > 0) {
        console.log(`\n${styler.bold("Configured aliases:")}`);
        for (const [alias, triple] of aliases) {
            console.log(`  ${styler.accent(alias.padEnd(16, " "))}${triple}`);
        }
    }

    if (info.source === "zig") {
        console.log(
            `\n${styler.bold("Supported Zig/LLVM triples:")} ${styler.dim("<arch>-<os>[-<abi>]")}`,
        );
        console.log(`  ${styler.dim("OS:")}   ${info.osList.join(", ")}`);
        console.log(
            `  ${styler.dim("Arch:")} ${info.archs.slice(0, 16).join(", ")}${info.archs.length > 16 ? ", ..." : ""}`,
        );
        console.log(`  ${styler.dim("ABI:")}  ${info.abis.join(", ")}`);
        console.log(
            `\n${styler.dim("Example: jsc build --target x86_64-linux-musl -r")}`,
        );
    } else {
        console.log(
            styler.dim(
                "\nInstall 'zig' for built-in cross-compilation to any target.",
            ),
        );
    }
}

export function cmdNew(opts, styler) {
    const dirArg = opts.positional[0];
    if (!dirArg) throw new Error("Usage: jsc new <dir>");
    const projectName = path.basename(path.resolve(dirArg));
    scaffoldProject(dirArg, projectName);
    if (!opts.quiet) {
        stepLine(
            styler,
            `created ${styler.accent(projectName)} at ${styler.cyan(dirArg)}`,
        );
    }
}

export function cmdInit(opts, styler) {
    const projectName = path.basename(process.cwd());
    scaffoldProject(process.cwd(), projectName);
    if (!opts.quiet) {
        stepLine(styler, `initialized ${styler.accent(projectName)}`);
    }
}

export function cmdClean(opts, styler) {
    const root = findProjectRoot() ?? process.cwd();
    const buildDir = path.join(root, BUILD_DIR_NAME);

    if (fs.existsSync(buildDir)) {
        fs.rmSync(buildDir, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 50,
        });
        if (!opts.quiet) {
            stepLine(
                styler,
                `removed ${styler.cyan(formatDisplayPath(buildDir))}`,
            );
        }
    } else if (!opts.quiet) {
        stepLine(styler, styler.dim("nothing to clean"));
    }
}
