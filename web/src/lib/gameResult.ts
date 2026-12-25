/** A stored result in words: your games say "win", other people's "1-0". */
export function resultText(result: string, t: (key: string) => string): string {
  return ['win', 'loss', 'draw'].includes(result) ? t(`play.result.${result}`) : result;
}
