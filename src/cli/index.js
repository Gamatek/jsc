import fs from "node:fs";
import { formatBuildFailure, formatDiagnostic } from "../diagnostic.js";
import { CliArgError, parseCliArgs } from "./args.js";
import { printHelp } from "./help.js";
import { findExternalPlugin, runExternalPlugin } from "./plugins.js";
import { makeStyler } from "./ui.js";
import {
    cmdBuild,
    cmdCheck,
    cmdClean,
    cmdInfo,
    cmdInit,
    cmdList,
    cmdNew,
    cmdRun,
    cmdTargets,
} from "./commands.js";

const pkgJson = JSON.parse(
    fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

export async function runCli(argv = process.argv.slice(2)) {
    let opts;
    try {
        opts = parseCliArgs(argv);
    } catch (err) {
        console.error(formatDiagnostic(err, { colorMode: "auto" }));
        process.exit(1);
    }

    const outStyler = makeStyler(opts.colorMode, process.stdout);
    const errStyler = makeStyler(opts.colorMode, process.stderr);

    if (opts.version || opts.command === "version") {
        console.log(`jsc ${pkgJson.version}`);
        return;
    }

    if (opts.list) {
        cmdList(outStyler);
        return;
    }

    if (opts.help || (opts.command === null && opts.positional.length === 0)) {
        printHelp(outStyler, pkgJson.version, opts.command);
        return;
    }

    if (opts.command === "help") {
        printHelp(outStyler, pkgJson.version, opts.positional[0] ?? null);
        return;
    }

    const tStart = performance.now();
    const isBuildLike =
        opts.command === "build" ||
        opts.command === "check" ||
        opts.command === "run";

    try {
        if (opts.changeDir) {
            process.chdir(opts.changeDir);
        }

        switch (opts.command) {
            case "new":
                cmdNew(opts, errStyler);
                break;
            case "init":
                cmdInit(opts, errStyler);
                break;
            case "clean":
                cmdClean(opts, errStyler);
                break;
            case "check":
                cmdCheck(opts, errStyler, pkgJson.version);
                break;
            case "build":
                await cmdBuild(opts, errStyler, pkgJson.version);
                break;
            case "run":
                await cmdRun(opts, errStyler, pkgJson.version);
                break;
            case "info":
                cmdInfo(outStyler, pkgJson.version);
                break;
            case "targets":
                cmdTargets(outStyler);
                break;
            default: {
                const candidate = opts.positional[0];
                const pluginPath = candidate
                    ? findExternalPlugin(candidate)
                    : null;
                if (pluginPath) {
                    const code = runExternalPlugin(pluginPath, [
                        ...opts.positional.slice(1),
                        ...opts.passArgs,
                    ]);
                    process.exit(code);
                }
                if (
                    candidate &&
                    (candidate.endsWith(".js") || fs.existsSync(candidate))
                ) {
                    throw new CliArgError(
                        `unknown command '${candidate}' (use 'jsc run ${candidate}' or 'jsc build ${candidate}')`,
                    );
                }
                throw new CliArgError(
                    `unknown command '${candidate ?? ""}' (run 'jsc --help' for available commands)`,
                );
            }
        }
    } catch (err) {
        console.error(formatDiagnostic(err, { colorMode: opts.colorMode }));
        if (isBuildLike && !opts.quiet && !opts.emitIR) {
            console.error(
                `\n${formatBuildFailure(performance.now() - tStart, { colorMode: opts.colorMode })}`,
            );
        }
        process.exit(1);
    }
}
