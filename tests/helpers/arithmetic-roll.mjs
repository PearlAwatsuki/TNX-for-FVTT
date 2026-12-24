/** Foundry の Roll の代わり。四則と min・max・floor だけを計算する。無い参照・サイコロは計算できない(本物と同じ) */
export class ArithmeticRoll {
    constructor(formula, data) {
        this.isDeterministic = !/\d+d\d+/i.test(formula);
        this.text = formula.replace(/@([a-zA-Z0-9_.-]+)/g, (_, path) => {
            const v = path.split(".").reduce((o, k) => o?.[k], data);
            if (typeof v !== "number") throw new Error(`Missing numeric reference: ${path}`);
            return `(${v})`;
        });
        if (!/^[\d\s+\-*/().,a-z]+$/.test(this.text)) throw new Error(`Unresolved: ${this.text}`);
    }
    evaluateSync() {
        this.total = Function("min", "max", "floor", `return (${this.text})`)(Math.min, Math.max, Math.floor);
        return this;
    }
    async evaluate() { return this.evaluateSync(); }
}
