import test from "node:test";
import assert from "node:assert/strict";
import { generateWidgetJs } from "../src/lib/web_widget.js";

test("widget renders bot title as text instead of interpolating it into HTML", () => {
  const script = generateWidgetJs("https://worker.example");
  assert.match(script, /<span class="mma-bot-title" id="mmaBotTitle"><\/span>/);
  assert.match(script, /titleEl\.textContent = botConfig\.botTitle;/);
  assert.doesNotMatch(script, /id="mmaBotTitle">['"]\s*\+\s*botConfig\.botTitle/);
});

test("widget escapes chat content before converting limited Markdown to HTML", () => {
  const script = generateWidgetJs("https://worker.example");
  assert.match(script, /function escapeHtml\(str\)/);
  assert.match(script, /bubble\.innerHTML = parseMarkdown\(text\)/);
  assert.match(script, /\.replace\(\/</);
});
