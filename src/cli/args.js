import { OPT_LEVELS } from "../config.js";
import { COMMAND_ALIASES, KNOWN_COMMANDS, OPTION_SPECS } from "./spec.js";

export { COMMAND_ALIASES, KNOWN_COMMANDS };

const LONG_MAP = new Map(
    OPTION_SPECS.filter((o) => o.long).map((o) => [o.long, o]),
);
const SHORT_MAP = new Map(
    OPTION_SPECS.filter((o) => o.short).map((o) => [o.short, o]),
);
const LONG_FLAGS = [...LONG_MAP.keys()];
const OPT_SET = new Set(OPT_LEVELS);

export class CliArgError extends Error {
    constructor(message) {
        super(message);
        this.name = "CliArgError";
    }
}

function editDistance(a, b) {
    const dp = Array.from({ length: a.length + 1 }, () =>
        new Array(b.length + 1).fill(0),
    );
    for (let i = 0; i <= a.length; i++) dp[i][0] = i;
    for (let j = 0; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + cost,
            );
        }
    }
    return dp[a.length][b.length];
}

function suggestFlag(unknown) {
    let best = null;
    let bestDist = 3;
    for (const candidate of LONG_FLAGS) {
        const d = editDistance(unknown, candidate);
        if (d < bestDist) {
            bestDist = d;
            best = candidate;
        }
    }
    return best;
}

function applyOption(opts, spec, value, flagLabel) {
    if (spec.kind === "flag") {
        opts[spec.key] = true;
    } else if (spec.kind === "count") {
        opts[spec.key] += 1;
    } else if (spec.kind === "enum") {
        if (!spec.values.includes(value)) {
            throw new CliArgError(
                `invalid value '${value}' for '${flagLabel}' (expected: ${spec.values.join(", ")})`,
            );
        }
        opts[spec.key] = value;
    } else {
        opts[spec.key] = value;
    }
}

export function parseCliArgs(rawArgs) {
    const doubleDashIdx = rawArgs.indexOf("--");
    const args = doubleDashIdx >= 0 ? rawArgs.slice(0, doubleDashIdx) : rawArgs;
    const passArgs = doubleDashIdx >= 0 ? rawArgs.slice(doubleDashIdx + 1) : [];

    const opts = {
        command: null,
        positional: [],
        outputPath: null,
        target: null,
        emitIR: false,
        keepIR: false,
        release: false,
        quiet: false,
        list: false,
        verbose: 0,
        optLevel: null,
        nativeCpu: false,
        fastInt: false,
        changeDir: null,
        colorMode: "auto",
        help: false,
        version: false,
        passArgs,
    };

    const idx = { i: 0 };
    function takeValue(flag, inlineVal) {
        if (inlineVal !== undefined) return inlineVal;
        if (idx.i + 1 >= args.length) {
            throw new CliArgError(`missing value for '${flag}'`);
        }
        return args[++idx.i];
    }

    for (; idx.i < args.length; idx.i++) {
        const arg = args[idx.i];

        if (arg.startsWith("--")) {
            const eqPos = arg.indexOf("=");
            const flag = eqPos >= 0 ? arg.slice(0, eqPos) : arg;
            const inlineVal = eqPos >= 0 ? arg.slice(eqPos + 1) : undefined;
            const spec = LONG_MAP.get(flag);
            if (!spec) {
                const suggestion = suggestFlag(flag);
                const hint = suggestion
                    ? ` (did you mean '${suggestion}'?)`
                    : "";
                throw new CliArgError(`unknown option '${flag}'${hint}`);
            }
            const needsVal = spec.kind === "value" || spec.kind === "enum";
            applyOption(
                opts,
                spec,
                needsVal ? takeValue(flag, inlineVal) : undefined,
                flag,
            );
            continue;
        }

        if (arg.startsWith("-") && arg.length > 1) {
            for (let j = 1; j < arg.length; j++) {
                const ch = arg[j];
                const spec = SHORT_MAP.get(ch);
                if (!spec) {
                    throw new CliArgError(`unknown option '-${ch}'`);
                }
                if (spec.kind === "opt") {
                    const lvl = arg.slice(j + 1);
                    if (!OPT_SET.has(lvl)) {
                        throw new CliArgError(
                            `invalid optimization level '-O${lvl}' (expected: ${OPT_LEVELS.map((l) => `-O${l}`).join(", ")})`,
                        );
                    }
                    opts.optLevel = `O${lvl}`;
                    break;
                }
                if (spec.kind === "value" || spec.kind === "enum") {
                    const rest = arg.slice(j + 1);
                    const val =
                        rest.length > 0 ? rest : takeValue(`-${ch}`, undefined);
                    applyOption(opts, spec, val, `-${ch}`);
                    break;
                }
                applyOption(opts, spec, undefined, `-${ch}`);
            }
            continue;
        }

        const normalized = COMMAND_ALIASES[arg] ?? arg;
        if (
            opts.command === null &&
            opts.positional.length === 0 &&
            KNOWN_COMMANDS.has(normalized)
        ) {
            opts.command = normalized;
        } else {
            opts.positional.push(arg);
            // Node-like direct execution (`jsc app.js --flag 1`) & plugins (`jsc fmt --check`):
            // once a non-command target is reached, forward all following args untouched.
            if (opts.command === null) {
                const trailing = args.slice(idx.i + 1);
                if (trailing.length > 0) {
                    opts.passArgs = [...trailing, ...opts.passArgs];
                }
                break;
            }
        }
    }

    return opts;
}
