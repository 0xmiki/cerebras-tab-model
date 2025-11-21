import * as vscode from "vscode";
import Cerebras from "@cerebras/cerebras_cloud_sdk";

const config = vscode.workspace.getConfiguration("tabExtension");
const apiKey = config.get<string>("cerebrasApiKey");

if (!apiKey) {
  vscode.window.showWarningMessage("Cerebras API key is not configured.");
}

const cerebras = new Cerebras({
  apiKey: apiKey,
});

const MODEL = "gpt-oss-120b";

const CODE_COMPLETION_SCHEMA = {
  type: "object",
  properties: {
    snippet: {
      type: "string",
      description: "The code implementation only.",
    },
  },
  required: ["snippet"],
  additionalProperties: false,
};

const SYSTEM_PROMPT = `You are an expert coding assistant.

MODE 1: AUTOCOMPLETE
1. The user might have a typo in the current word.
2. Generate the correct code to complete or fix the current statement.

MODE 2: PLAN EXECUTION
1. The user wrote comments (the PLAN) and just hit Enter.
2. Generate the code that satisfies the [PLAN].
`;

let debounceTimeout: NodeJS.Timeout | undefined;

function isLineComment(text: string, languageId: string): boolean {
  const commentMarkers: { [key: string]: string } = {
    javascript: "//",
    typescript: "//",
    javascriptreact: "//",
    typescriptreact: "//",
    c: "//",
    cpp: "//",
    csharp: "//",
    java: "//",
    go: "//",
    rust: "//",
    python: "#",
    ruby: "#",
    shellscript: "#",
    yaml: "#",
    dockerfile: "#",
    lua: "--",
    sql: "--",
  };
  const marker = commentMarkers[languageId] || "//";
  return text.trimStart().startsWith(marker);
}

function getPreviousCommentBlock(
  document: vscode.TextDocument,
  lineIndex: number
) {
  const commentMarkers: { [key: string]: string } = {
    javascript: "//",
    typescript: "//",
    javascriptreact: "//",
    typescriptreact: "//",
    c: "//",
    cpp: "//",
    csharp: "//",
    java: "//",
    go: "//",
    rust: "//",
    python: "#",
    ruby: "#",
    shellscript: "#",
    yaml: "#",
    dockerfile: "#",
    lua: "--",
    sql: "--",
  };
  const marker = commentMarkers[document.languageId] || "//";

  if (lineIndex < 0) return null;
  const prevLineText = document.lineAt(lineIndex).text;
  if (!prevLineText.trimStart().startsWith(marker)) return null;

  let startLine = lineIndex;
  while (startLine > 0) {
    const lineAbove = document.lineAt(startLine - 1).text.trimStart();
    if (lineAbove.startsWith(marker)) {
      startLine--;
    } else {
      break;
    }
  }

  const commentLines: string[] = [];
  for (let i = startLine; i <= lineIndex; i++) {
    const raw = document.lineAt(i).text.trimStart();
    const content = raw.substring(marker.length).trim();
    commentLines.push(content);
  }
  return commentLines.join("\n");
}

export function activate(context: vscode.ExtensionContext) {
  console.log("Cerebras Structured Copilot Activated");

  const provider: vscode.InlineCompletionItemProvider = {
    provideInlineCompletionItems(document, position, context, token) {
      if (debounceTimeout) clearTimeout(debounceTimeout);

      // 1. IMMEDIATE CHECK: In comment?
      if (
        isLineComment(document.lineAt(position.line).text, document.languageId)
      ) {
        return { items: [] };
      }

      return new Promise<vscode.InlineCompletionItem[]>((resolve) => {
        debounceTimeout = setTimeout(async () => {
          if (token.isCancellationRequested) {
            resolve([]);
            return;
          }

          const currentLineNow = document.lineAt(position.line).text;
          if (isLineComment(currentLineNow, document.languageId)) {
            resolve([]);
            return;
          }

          // --- LOGIC FOR REPLACING TYPOS ---
          // We calculate the range of the "word" currently being typed.
          // e.g. "funtio|" -> wordRange covers "funtio"
          const wordRange = document.getWordRangeAtPosition(position);

          // If we are in the middle of a word, we want to start the prompt BEFORE that word
          // so the AI generates the FULL CORRECT word.
          const replaceRangeStart = wordRange ? wordRange.start : position;
          const replaceRange = new vscode.Range(replaceRangeStart, position);

          // 2. PLAN DETECTION
          const prevCommentBlock = getPreviousCommentBlock(
            document,
            position.line - 1
          );
          const isCurrentLineEmpty = currentLineNow.trim().length === 0;

          let prompt = "";
          let isPlanMode = false;

          if (prevCommentBlock && isCurrentLineEmpty) {
            isPlanMode = true;
            // In Plan Mode, we don't replace text, we just insert.
            const rangeBefore = new vscode.Range(
              new vscode.Position(0, 0),
              position
            );
            const rangeAfter = new vscode.Range(
              position,
              new vscode.Position(position.line + 50, 0)
            );

            prompt = `
[CODE_BEFORE_CURSOR]
${document.getText(rangeBefore)}
[CURSOR]
[CODE_AFTER_CURSOR]
${document.getText(rangeAfter)}

[PLAN]
${prevCommentBlock}

Instruction: Generate the code to implement the [PLAN] immediately.`;
          } else {
            // --- AUTOCOMPLETE / TYPO FIX MODE ---
            // Note: We use 'replaceRangeStart' to cut off the text.
            // This effectively hides the typo from the AI, asking it to predict what SHOULD be there.
            const rangeBefore = new vscode.Range(
              new vscode.Position(Math.max(0, position.line - 50), 0),
              replaceRangeStart
            );

            const rangeAfter = new vscode.Range(
              position, // Keep suffix starting from actual cursor to avoid duplicating end of word
              new vscode.Position(position.line + 15, 0)
            );

            prompt = `
[CODE_BEFORE_CURSOR]
${document.getText(rangeBefore)}
[CURSOR]
[CODE_AFTER_CURSOR]
${document.getText(rangeAfter)}

Instruction: Generate the code to fill [CURSOR]. If the user was typing a word, output the full correct word.`;
          }

          try {
            const response: any = await cerebras.chat.completions.create({
              messages: [
                { role: "system", content: SYSTEM_PROMPT },
                { role: "user", content: prompt },
              ],
              model: MODEL,
              stream: false,
              temperature: isPlanMode ? 0.2 : 0.1,
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: "code_completion",
                  strict: true,
                  schema: CODE_COMPLETION_SCHEMA,
                },
              },
            });

            if (token.isCancellationRequested) {
              resolve([]);
              return;
            }

            const content = response.choices[0]?.message?.content;
            if (!content) {
              resolve([]);
              return;
            }

            let parsed;
            try {
              parsed = JSON.parse(content);
            } catch (e) {
              resolve([]);
              return;
            }

            let suggestion = parsed.snippet || "";

            // --- OVERLAP REMOVAL ---
            const suffix: any = document.getText(
              new vscode.Range(
                position,
                new vscode.Position(position.line + 5, 0)
              )
            );
            if (suffix.length > 0) {
              const firstLineSuffix = suffix.split("\n")[0].trim();
              if (firstLineSuffix && suggestion.includes(firstLineSuffix)) {
                suggestion = suggestion.split(firstLineSuffix)[0];
              }
            }

            if (!suggestion.trim()) {
              resolve([]);
              return;
            }

            // --- CRITICAL: USE REPLACE RANGE ---
            // If in Plan Mode, we insert at cursor.
            // If in Autocomplete Mode, we OVERWRITE the range (fixing the typo).
            const finalRange = isPlanMode
              ? new vscode.Range(position, position)
              : replaceRange;

            const item = new vscode.InlineCompletionItem(
              suggestion,
              finalRange
            );

            resolve([item]);
          } catch (err) {
            console.error("Cerebras API Error:", err);
            resolve([]);
          }
        }, 333);
      });
    },
  };

  context.subscriptions.push(
    vscode.languages.registerInlineCompletionItemProvider(
      { pattern: "**" },
      provider
    )
  );
}

export function deactivate() {
  if (debounceTimeout) clearTimeout(debounceTimeout);
}
