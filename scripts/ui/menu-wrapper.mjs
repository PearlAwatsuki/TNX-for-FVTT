/**
 * 右クリックメニューの項目を、右クリックした要素だけを受け取る形で書けるようにする。
 *
 * 本体は、表示するか(visible)を「要素」で、押したとき(onClick)を「イベント, 要素」で呼ぶ。要素は、いつも最後に渡される。
 * イベントかどうかを型(instanceof Event)で見分けてはいけない: 別ウィンドウに出したシートから届くイベントは、
 * このウィンドウの Event ではない。
 * @param {object[]} menu
 * @returns {object[]}
 */
export function wrapMenu(menu) {
    return menu.map(option => ({ ...option, onClick: (...args) => option.onClick(args.at(-1)) }));
}
