/**
 * @fileoverview AE の旧フラグ「組み合わせても重複しない」(noComboStack)を消す移行(2026-12-13)。
 *
 * ユーザー指示で「重複可」1つにまとめた: 1つの効果から1回の判定(またはダメージの算出)が受ける修正は
 * 1回分で、「重複可」の無い効果は当たった行のうち最も効果の大きい1行だけを採る(_gatherBonusSources)。
 * 旧フラグは読まなくなったので、ワールドの AE から消す。ほかのフラグ(重複可・効果 ID など)は残す。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { setForcedDeletion } from "./forced-deletion.mjs";

/**
 * ワールドのアクター・アイテム・アクターの埋め込みアイテムの AE から noComboStack を消す。
 * @param {object} game Foundry の game(actors・items を読む)
 * @returns {Promise<number>} 消した AE の数
 */
export async function removeNoComboStackFlags(game) {
    const owners = [...(game.actors?.contents ?? []), ...(game.items?.contents ?? []),
        ...(game.actors?.contents ?? []).flatMap(actor => actor.items?.contents ?? [])];
    let count = 0;
    for (const owner of owners) {
        for (const effect of owner.effects?.contents ?? []) {
            if (!Object.hasOwn(effect.flags?.[SYSTEM_ID] ?? {}, "noComboStack")) continue;
            await effect.update(setForcedDeletion({}, `flags.${SYSTEM_ID}.noComboStack`));
            count++;
        }
    }
    return count;
}
