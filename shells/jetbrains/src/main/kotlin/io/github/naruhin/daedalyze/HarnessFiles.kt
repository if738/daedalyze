package io.github.naruhin.daedalyze

import java.io.IOException
import java.nio.file.InvalidPathException
import java.nio.file.Path

/** Which files belong to the harness, and which reported files may be opened: as in shells/vscode/src/{watch,paths}.ts. */
object HarnessFiles {
    /** Entries of a project root that show it has a harness. */
    val MARKERS = listOf("CLAUDE.md", "AGENTS.md", ".claude", ".codex", ".agents", ".ai", ".daedalyze/config.yaml", ".mcp.json", ".cursor",
        ".cursorrules", ".github/copilot-instructions.md", ".opencode", "opencode.json", "opencode.jsonc")

    private val EXCLUDED = Regex("""(^|/)(node_modules|\.git)(/|$)""")
    private val INSTRUCTION = Regex("""(^|/)(CLAUDE\.md|CLAUDE\.local\.md|AGENTS\.md|AGENTS\.override\.md|GEMINI\.md|CONTEXT\.md|opencode\.jsonc?)$""")
    private val DIRECTORY = Regex("""(^|/)(\.claude|\.codex|\.agents|\.ai|\.opencode)(/|$)""")

    /** Directories that hold more than the harness: only the places the adapters of Cursor and Copilot CLI read. */
    private val SHARED = Regex(
        """(^|/)(\.cursor|\.github|\.cursor/(rules|skills|agents|commands)(/.*)?|\.cursor/(hooks|mcp|permissions|sandbox)\.json|""" +
            """\.grok/(skills|agents)(/.*)?|\.github/(instructions|agents|skills|hooks|copilot)(/.*)?|""" +
            """\.github/(copilot-instructions\.md|mcp\.json))$""",
    )
    private val CACHE = Regex("""^\.daedalyze/cache(/|$)""")

    /** What a source of the config can read, when it describes the whole project. */
    private val READABLE = Regex("""\.(mdc?|markdown|ya?ml|jsonc?|toml)$""", RegexOption.IGNORE_CASE)

    /**
     * Whether a change of this project-relative path (with `/`) can change the harness.
     * [sources] are the directories that the config describes (`sourceRoots` of the server), "" for the whole project.
     */
    fun isHarnessFile(path: String, sources: List<String> = emptyList()): Boolean = when {
        path.isEmpty() || path.startsWith("../") || EXCLUDED.containsMatchIn(path) || CACHE.containsMatchIn(path) -> false
        path == ".mcp.json" || path == ".cursorrules" || path == ".daedalyze" || path.startsWith(".daedalyze/") -> true
        sources.any { if (it.isEmpty()) READABLE.containsMatchIn(path) else path == it || path.startsWith("$it/") } -> true
        else -> INSTRUCTION.containsMatchIn(path) || DIRECTORY.containsMatchIn(path) || SHARED.containsMatchIn(path)
    }

    private val USER_DIRS = setOf(".claude", ".codex", ".agents", ".copilot", ".cursor", ".config/opencode", ".opencode")

    /** Variables that move one of them out of the home, as the adapters declare them. */
    private val VARIABLES = listOf(
        Triple(".claude", "CLAUDE_CONFIG_DIR", ""),
        Triple(".codex", "CODEX_HOME", ""),
        Triple(".copilot", "COPILOT_HOME", ""),
        // Of two for one directory the last that is set counts.
        Triple(".config/opencode", "XDG_CONFIG_HOME", "opencode"),
        Triple(".config/opencode", "OPENCODE_CONFIG_DIR", ""),
    )

    /** Where those variables lead; a relative path starts at [directory], where the server runs. */
    fun moved(environment: Map<String, String>, directory: Path): Map<String, Path> = VARIABLES.mapNotNull { (dir, name, below) ->
        try {
            environment[name]?.takeIf { it.isNotEmpty() }?.let { dir to directory.resolve(it).resolve(below) }
        } catch (_: InvalidPathException) {
            null
        }
    }.toMap()

    /** Never opened. */
    private val SECRETS = setOf(".claude/.credentials.json", ".codex/auth.json")

    /** In these the account and the sessions are next to the harness: only what the adapters read is opened. */
    private val ONLY = mapOf(
        ".copilot" to Regex(
            """^\.copilot/(copilot-instructions\.md$|(settings|mcp-config)\.json$|(instructions|skills|agents|hooks|installed-plugins)/)""",
        ),
        ".cursor" to Regex("""^\.cursor/((mcp|hooks|permissions|sandbox)\.json$|(rules|skills|agents|commands|plugins/local)/)"""),
        ".config/opencode" to Regex(
            """^\.config/opencode/((agents\.md|config\.json|opencode\.jsonc?)$|(agents?|commands?|modes?|skills?|plugins?)/)""",
        ),
    )

    private fun isSecret(path: String): Boolean =
        path in SECRETS || ONLY[userDir(path)]?.containsMatchIn(path) == false

    /** The one of [USER_DIRS] a path with `/` is in. */
    private fun userDir(path: String): String? = USER_DIRS.find { path.startsWith("$it/") }

    /**
     * An existing file the server or the UI named: project-relative and inside
     * [root], or `~/…` inside the user layer when [home] is given (credentials
     * excepted), where [moved] names the directories that are not in it. Symlinks may not lead out. `null` for anything else.
     */
    fun resolve(root: Path, home: Path?, file: String, moved: Map<String, Path> = emptyMap()): Path? {
        if (!file.startsWith("~")) return inside(root, file)
        if (home == null || !(file.startsWith("~/") || file.startsWith("~\\"))) return null
        val path = file.drop(2).replace('\\', '/')
        val name = userDir(path) ?: return null
        val directory = moved[name] ?: home.resolve(name)
        val target = inside(directory, path.drop(name.length + 1)) ?: return null
        val real = directory.toRealPath().relativize(target.toRealPath()).joinToString("/").lowercase()
        return target.takeIf { !isSecret("$name/$real") }
    }

    private fun inside(root: Path, file: String): Path? = try {
        val absolute = file.startsWith("/") || file.startsWith("\\") || Regex("^[a-zA-Z]:").containsMatchIn(file)
        val base = root.toAbsolutePath().normalize()
        val target = base.resolve(file).normalize()
        target.takeIf {
            !absolute && it != base && it.startsWith(base) && it.toRealPath().startsWith(base.toRealPath())
        }
    } catch (_: InvalidPathException) {
        null
    } catch (_: IOException) {
        null
    }
}
