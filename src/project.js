import fs from "node:fs";
import path from "node:path";
import {
    BUILD_DIR_NAME,
    ENTRY_CANDIDATES,
    getProfile,
    isWindowsTarget,
} from "./config.js";

export class ProjectError extends Error {
    constructor(message) {
        super(message);
        this.name = "ProjectError";
    }
}

export function findProjectRoot(startDir = process.cwd()) {
    let dir = path.resolve(startDir);
    while (true) {
        if (fs.existsSync(path.join(dir, "package.json"))) {
            return dir;
        }
        const parent = path.dirname(dir);
        if (parent === dir) return null;
        dir = parent;
    }
}

export function loadProject(startDir = process.cwd()) {
    const root = findProjectRoot(startDir);
    if (!root) {
        throw new ProjectError(
            "Could not find 'package.json' in current directory or any parent directory.",
        );
    }

    const pkgPath = path.join(root, "package.json");
    let pkg;
    try {
        pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    } catch (err) {
        throw new ProjectError(
            `Invalid package.json at '${pkgPath}': ${err.message}`,
        );
    }

    const name = (pkg.name || path.basename(root)).replace(/^@[^/]+\//, "");
    const candidates = [pkg.main, ...ENTRY_CANDIDATES].filter(Boolean);
    let entry = null;
    for (const rel of candidates) {
        const full = path.join(root, rel);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            entry = full;
            break;
        }
    }

    if (!entry) {
        throw new ProjectError(
            `Could not find entry file in '${root}'. Checked: ${candidates.join(", ")}`,
        );
    }

    return { root, pkg, name, entry };
}

export function resolveBuildOutput(
    root,
    name,
    { release = false, target = null } = {},
) {
    const profile = getProfile(release);
    const ext = isWindowsTarget(target) ? ".exe" : "";
    if (target) {
        const safeTarget = target.replace(/[\\/]+/g, "-");
        return path.join(
            root,
            BUILD_DIR_NAME,
            safeTarget,
            profile.dir,
            `${name}${ext}`,
        );
    }
    return path.join(root, BUILD_DIR_NAME, profile.dir, `${name}${ext}`);
}

export function scaffoldProject(targetDir, projectName) {
    const absDir = path.resolve(targetDir);
    const pkgPath = path.join(absDir, "package.json");
    const mainPath = path.join(absDir, "src", "main.js");
    const gitignorePath = path.join(absDir, ".gitignore");

    if (fs.existsSync(pkgPath)) {
        throw new ProjectError(
            `A project already exists at '${absDir}' (package.json found).`,
        );
    }

    fs.mkdirSync(path.dirname(mainPath), { recursive: true });

    const pkg = {
        name: projectName,
        version: "0.1.0",
        type: "module",
        main: "src/main.js",
        scripts: {
            build: "jsc build --release",
            run: "jsc run",
            check: "jsc check",
        },
    };
    fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 4)}\n`, "utf8");

    if (!fs.existsSync(mainPath)) {
        fs.writeFileSync(
            mainPath,
            `console.log("Hello, ${projectName}!");\n`,
            "utf8",
        );
    }

    if (!fs.existsSync(gitignorePath)) {
        fs.writeFileSync(
            gitignorePath,
            "build/\n*.ll\n*.o\n*.obj\n*.exe\n*.pdb\n",
            "utf8",
        );
    }

    return { root: absDir, pkgPath, mainPath, gitignorePath };
}
