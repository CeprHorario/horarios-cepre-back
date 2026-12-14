/** PRNG local reproducible: nunca usa Math.random ni estado global. */
export class Aleatorio {
  private estado: number;
  constructor(semilla: number | string) {
    let hash = 2166136261;
    for (const char of String(semilla))
      hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    this.estado = hash >>> 0;
  }
  siguiente(): number {
    this.estado = (this.estado + 0x6d2b79f5) | 0;
    let value = Math.imul(this.estado ^ (this.estado >>> 15), 1 | this.estado);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }
  entero(limite: number): number {
    if (!Number.isSafeInteger(limite) || limite <= 0)
      throw new Error('Límite aleatorio inválido');
    return Math.floor(this.siguiente() * limite);
  }
  mezclar<T>(items: readonly T[]): T[] {
    const result = [...items];
    for (let index = result.length - 1; index > 0; index--) {
      const other = this.entero(index + 1);
      [result[index], result[other]] = [result[other], result[index]];
    }
    return result;
  }
  swap<T>(items: readonly T[]): T[] {
    const result = [...items];
    if (result.length < 2) return result;
    const first = this.entero(result.length);
    let second = this.entero(result.length - 1);
    if (second >= first) second++;
    [result[first], result[second]] = [result[second], result[first]];
    return result;
  }
}
