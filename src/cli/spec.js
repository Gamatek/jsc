import { COLOR_MODES, OPT_LEVELS } from "../config.js";

const colorList = COLOR_MODES.join(", ");

export const OPTION_SPECS = Object.freeze([
    {
        key: "version",
        short: "V",
        long: "--version",
        kind: "flag",
        desc: "Print version and exit",
        global: true,
    },
    {
        key: "list",
        long: "--list",
        kind: "flag",
        desc: "List built-in and external jsc-* commands",
        global: true,
    },
    {
        key: "release",
        short: "r",
        long: "--release",
        kind: "flag",
        desc: "Optimize for release (-O3, stripped)",
        commands: ["build", "run"],
    },
    {
        key: "outputPath",
        short: "o",
        long: "--output",
        kind: "value",
        arg: "<file>",
        desc: "Output executable path",
        commands: ["build", "run"],
    },
    {
        key: "target",
        long: "--target",
        kind: "value",
        arg: "<triple>",
        desc: "Target triple or alias from jsc.config.json",
        commands: ["build", "run"],
    },
    {
        key: "emitIR",
        long: "--emit-ir",
        kind: "flag",
        desc: "Print LLVM IR to stdout without linking",
        commands: ["build", "run"],
    },
    {
        key: "keepIR",
        long: "--keep-ir",
        kind: "flag",
        desc: "Save generated .ll file next to the binary",
        commands: ["build", "run"],
    },
    {
        key: "optLevel",
        short: "O",
        kind: "opt",
        arg: `0..${OPT_LEVELS[OPT_LEVELS.length - 1]}`,
        desc: "Optimization level",
        commands: ["build", "run"],
    },
    {
        key: "nativeCpu",
        long: "--native-cpu",
        kind: "flag",
        desc: "Optimize for host CPU instructions (-march=native / -mcpu=native)",
        commands: ["build", "run"],
    },
    {
        key: "fastInt",
        long: "--fast-int",
        kind: "flag",
        desc: "Optimize pure integer functions with 64-bit integer arithmetic",
        commands: ["build", "run"],
    },
    {
        key: "verbose",
        short: "v",
        long: "--verbose",
        kind: "count",
        desc: "Verbose output (-vv for pipeline breakdown)",
        global: true,
    },
    {
        key: "quiet",
        short: "q",
        long: "--quiet",
        kind: "flag",
        desc: "Suppress status output",
        global: true,
    },
    {
        key: "colorMode",
        long: "--color",
        kind: "enum",
        arg: "<mode>",
        values: COLOR_MODES,
        desc: `Color mode (${colorList})`,
        global: true,
    },
    {
        key: "changeDir",
        short: "C",
        kind: "value",
        arg: "<dir>",
        desc: "Run as if started in <dir>",
        global: true,
    },
    {
        key: "help",
        short: "h",
        long: "--help",
        kind: "flag",
        desc: "Show help",
        global: true,
    },
]);

export const COMMAND_SPECS = Object.freeze([
    { name: "new", usage: "<dir>", desc: "Create a new jsc project" },
    {
        name: "init",
        usage: "[options]",
        desc: "Initialize a jsc project in the current directory",
    },
    {
        name: "check",
        alias: "c",
        usage: "[options] [file]",
        desc: "Type-check and verify IR without linking",
    },
    {
        name: "build",
        alias: "b",
        usage: "[options] [file]",
        desc: "Compile project or file to build/",
    },
    {
        name: "run",
        alias: "r",
        usage: "[options] [file] [-- args]",
        desc: "Compile and run immediately",
    },
    {
        name: "info",
        usage: "",
        desc: "Show toolchain, host target, and project info",
    },
    {
        name: "targets",
        usage: "",
        desc: "List available targets from the toolchain and config",
    },
    { name: "clean", usage: "", desc: "Remove build/ artifacts" },
    { name: "help", usage: "[command]", desc: "Show help for a command" },
    { name: "version", usage: "", desc: "Print version" },
]);

export const COMMAND_ALIASES = Object.freeze(
    Object.fromEntries(
        COMMAND_SPECS.filter((c) => c.alias).map((c) => [c.alias, c.name]),
    ),
);

export const KNOWN_COMMANDS = new Set(COMMAND_SPECS.map((c) => c.name));
