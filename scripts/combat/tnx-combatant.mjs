/**
 * @fileoverview TnxCombatant — カット進行の Combatant 派生クラス。
 *
 * カット進行の参加者。イニシアチブは system.json で CSカレント(表示中の CS 実効値
 * ＝`@system.combatSpeed.displayTotal`)に設定済みのため、ここでは上書きしない。
 * このクラスはクラスの定義・CONFIG 登録(「器」)のみを持つ。
 */

export class TnxCombatant extends Combatant {
}
