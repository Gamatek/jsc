import { COMMAND_ALIASES, COMMAND_SPECS, OPTION_SPECS } from "./spec.js";

function formatOptionLabel(spec) {
    if (spec.kind === "opt") {
        return { plain: `-O${spec.arg}`, styled: (c) => c(`-O${spec.arg}`) };
    }
    const shortPart = spec.short ? `-${spec.short}` : "  ";
    const sep = spec.short && spec.long ? ", " : spec.long ? "  " : "";
    const longPart = spec.long
        ? `${spec.long}${spec.kind === "count" ? "..." : ""}`
        : "";
    const argPart = spec.kind !== "opt" && spec.arg ? ` ${spec.arg}` : "";
    const plain = `${shortPart}${sep}${longPart}${argPart}`;
    return {
        plain,
        styled: (c, d) =>
            `${c(`${shortPart}${sep}${longPart}`)}${argPart ? d(argPart) : ""}`,
    };
}

function renderOptions(specs, styler) {
    const labels = specs.map(formatOptionLabel);
    const width = Math.max(...labels.map((l) => l.plain.length));
    return specs
        .map((spec, i) => {
            const pad = " ".repeat(width - labels[i].plain.length + 3);
            return `  ${labels[i].styled(styler.accent, styler.dim)}${pad}${spec.desc}`;
        })
        .join("\n");
}

function renderCommands(styler) {
    const labels = COMMAND_SPECS.map((cmd) =>
        cmd.alias ? `${cmd.name}, ${cmd.alias}` : cmd.name,
    );
    const width = Math.max(...labels.map((l) => l.length));
    return COMMAND_SPECS.map((cmd, i) => {
        const pad = " ".repeat(width - labels[i].length + 4);
        return `  ${styler.accent(labels[i])}${pad}${cmd.desc}`;
    }).join("\n");
}

export function printHelp(styler, version, rawSubcommand = null) {
    const name = COMMAND_ALIASES[rawSubcommand] ?? rawSubcommand;

    if (name) {
        const cmd = COMMAND_SPECS.find((item) => item.name === name);
        if (cmd) {
            const cmdOpts = OPTION_SPECS.filter(
                (o) => o.global || (o.commands && o.commands.includes(name)),
            );
            console.log(`${styler.jsBadge(" JSc ")} ${styler.bold(cmd.name)} ${styler.dim("-")} ${cmd.desc}

${styler.bold("USAGE")}
  jsc ${cmd.name}${cmd.usage ? ` ${styler.dim(cmd.usage)}` : ""}

${styler.bold("OPTIONS")}
${renderOptions(cmdOpts, styler)}`);
            return;
        }
    }

    const topOpts = OPTION_SPECS.filter((o) => o.global || o.key === "release");

    console.log(`${styler.jsBadge(" JSc ")} ${styler.bold(`v${version}`)} ${styler.dim("- JavaScript compiler")}

${styler.bold("USAGE")}
  jsc ${styler.dim("[options] <command> [args...]")}

${styler.bold("COMMANDS")}
${renderCommands(styler)}

${styler.bold("OPTIONS")}
${renderOptions(topOpts, styler)}

${styler.dim("Config: jsc.config.json · package.json#jsc · ~/.jsc/config.json")}
${styler.dim("Run 'jsc help <command>' or 'jsc --list' for more details.")}`);
}
