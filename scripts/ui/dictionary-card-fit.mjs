/**
 * @fileoverview 辞典カードの文字を枠に収める(辞典ブラウザのカードとツールチップで共用)。
 *
 * - パラメータの値(『タイミング』『購』など): 1行で出し、入りきらない分だけ横に縮める
 * - 効果文(解説・条件): カードが固定の高さからはみ出すとき、収まる大きさまで文字を小さくする
 *
 * 実際の寸法を測って決めるので、描画された後に呼ぶ。カードは画面外の描画を省いている
 * (content-visibility)ため、辞典ブラウザでは見える所に近づいたカードだけを測る。
 */

/** 効果文の縮小率の下限。これより小さくはしない(通常の文章では届かない) */
const MIN_TEXT_SCALE = 0.3;
/** 縮小率を探す細かさ(二分探索の回数。0.7 の幅を 2^7 に分ける) */
const SEARCH_STEPS = 7;

/**
 * パラメータの値を横に縮める倍率。
 * @param {number} natural 縮めないときの幅
 * @param {number} available 使える幅
 * @returns {number} 1=縮めない
 */
export function squeezeRatio(natural, available) {
    if (!(natural > 0) || !(available > 0) || natural <= available) return 1;
    return available / natural;
}

/**
 * 収まる最大の縮小率を探す。
 * @param {(scale: number) => boolean} fits その縮小率で枠に収まるか
 * @returns {number} 1=縮めない。下限でも収まらなければ下限
 */
export function largestFittingScale(fits) {
    if (fits(1)) return 1;
    let low = MIN_TEXT_SCALE;
    let high = 1;
    for (let i = 0; i < SEARCH_STEPS; i++) {
        const mid = (low + high) / 2;
        if (fits(mid)) low = mid;
        else high = mid;
    }
    return low;
}

/**
 * 1枚のカードの文字を枠に収める。幅が変わったときは呼び直せばよい(毎回、縮める前から測り直す)。
 * @param {HTMLElement} card .tnx-dict-card
 */
export function fitDictionaryCard(card) {
    // 値の幅は、まとめて測ってからまとめて書く(1つずつだと配置計算が何度も走る)
    const values = [...card.querySelectorAll(".tnx-dict-card__param > span")];
    for (const value of values) value.style.transform = "";
    const ratios = values.map((value) => {
        const row = value.parentElement;
        // offsetLeft は同じ基準(row の外側)どうしの差を取る=ラベルと間隔を除いた残り幅
        return squeezeRatio(value.offsetWidth, row.offsetLeft + row.clientWidth - value.offsetLeft);
    });
    values.forEach((value, i) => {
        if (ratios[i] < 1) value.style.transform = `scaleX(${ratios[i].toFixed(4)})`;
    });

    const scale = largestFittingScale((s) => {
        card.style.setProperty("--tnx-dict-text-scale", String(s));
        return card.scrollHeight <= card.clientHeight;
    });
    card.style.setProperty("--tnx-dict-text-scale", String(scale));
}

/**
 * スクロールする一覧の中のカードを、見える所に近づいたものから枠に収める。
 * 一覧の幅が変わったら(カードの幅が変わる種別があるため)測り直す。
 * @param {HTMLElement} scroller スクロールする要素
 * @returns {() => void} 監視をやめる関数
 */
export function observeDictionaryCards(scroller) {
    const cards = scroller.querySelectorAll(".tnx-dict-card");
    /** 収めたときのカードの幅(同じ幅なら測り直さない) */
    const fittedWidth = new WeakMap();
    const visible = new IntersectionObserver((entries) => {
        for (const { isIntersecting, target } of entries) {
            if (!isIntersecting || fittedWidth.get(target) === target.offsetWidth) continue;
            fitDictionaryCard(target);
            fittedWidth.set(target, target.offsetWidth);
        }
    }, { root: scroller, rootMargin: "400px 0px" });
    const observeAll = () => { for (const card of cards) visible.observe(card); };

    let width = scroller.clientWidth;
    const resized = new ResizeObserver(() => {
        if (scroller.clientWidth === width) return;
        width = scroller.clientWidth;
        // 監視し直すと、いま見えているカードがもう一度通知される
        visible.disconnect();
        observeAll();
    });
    observeAll();
    resized.observe(scroller);
    return () => { visible.disconnect(); resized.disconnect(); };
}

/** ホットバーのツールチップの用途名を、カードの幅に入るよう横に縮める。 */
function fitUsageNames(tooltip) {
    const names = [...tooltip.querySelectorAll(".hotbar-tip__name > span")];
    const ratios = names.map(name => squeezeRatio(name.offsetWidth, name.parentElement.clientWidth));
    names.forEach((name, i) => { if (ratios[i] < 1) name.style.transform = `scaleX(${ratios[i].toFixed(4)})`; });
}

/**
 * ツールチップに出た辞典カードを枠に収める(ready で1回呼ぶ)。
 * ツールチップの中身は出すたびに差し替わるので、差し替わったところで測る(画面に描かれる前に済む)。
 */
export function registerDictionaryCardTooltipFit() {
    const tooltip = game.tooltip?.tooltip;
    if (!tooltip) return;
    new MutationObserver(() => {
        for (const card of tooltip.querySelectorAll(".tnx-dict-card")) fitDictionaryCard(card);
        fitUsageNames(tooltip);
    }).observe(tooltip, { childList: true });
}
