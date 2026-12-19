import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// キャラクターシートのヘッダー(header.hbs)の神業。編集モードの枠の見た目を閲覧モードのボタンと
// 同じにし、働き(アイテムシートを開く・右クリックの編集メニュー・空の枠へのドロップ)は変えない。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const hbs = readFileSync(path.join(root, "templates", "actor", "parts", "header.hbs"), "utf8");
const editBlock = hbs.slice(hbs.indexOf("{{#each miracleSlots as |slot|}}"), hbs.indexOf("{{/each}}", hbs.indexOf("{{#each miracleSlots as |slot|}}")));
const filled = editBlock.slice(editBlock.indexOf("{{else}}"));

describe("ヘッダーの編集モードの神業の枠", () => {
    it("入っている枠は閲覧モードと同じボタンの作り(クラス・稲妻・名前の札)", () => {
        expect(filled).toMatch(/<button[^>]*class="[^"]*\bmiracle-use-button\b/);
        expect(filled).toContain('<i class="fas fa-bolt"></i>');
        expect(filled).toMatch(/<span class="tnx-linked-btn__label miracle-name__label">\{\{slot\.name\}\}<\/span>/);
    });

    it("入っている枠の働きは変えない(アイテムシートを開く・右クリックの編集メニュー)", () => {
        expect(filled).toMatch(/data-action="openItemSheet"[^>]*data-item-id="\{\{slot\._id\}\}"[^>]*data-context-menu="item-edit"/);
    });

    it("空の枠はドロップの箱のまま", () => {
        expect(editBlock).toContain('data-drop-area="miracle"><span>神業をここにドロップ</span>');
    });
});
