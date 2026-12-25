export const AGENT_FILES_ITEM_TYPE = "agent_attachment";

export interface TurnFileRow {
  role: "files" | "answer" | "boundary" | "other";
  turnId?: string | undefined;
  createdAt?: string | undefined;
}

function answerBelow(rows: readonly TurnFileRow[], filesIndex: number): number {
  const turnId = rows[filesIndex]?.turnId;
  let answer = -1;
  if (turnId === undefined) return answer;
  for (let index = filesIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || row.role === "boundary" || (row.turnId !== undefined && row.turnId !== turnId)) break;
    if (row.role === "answer" && row.turnId === turnId) answer = index;
  }
  return answer;
}

export function filesBelowAnswers<Row>(rows: Row[], read: (row: Row) => TurnFileRow): Row[] {
  const facts = rows.map(read);
  const filesByAnswer = new Map<number, Row[]>();
  const moved = new Set<number>();
  for (const [index, row] of rows.entries()) {
    if (facts[index]?.role !== "files") continue;
    const answer = answerBelow(facts, index);
    if (answer < 0) continue;
    moved.add(index);
    filesByAnswer.set(answer, [...(filesByAnswer.get(answer) ?? []), row]);
  }
  if (moved.size === 0) return rows;
  return rows.flatMap((row, index) => (moved.has(index) ? [] : [row, ...(filesByAnswer.get(index) ?? [])]));
}

export function answersAboveOlderFiles<Row extends { id: string }>(
  rows: readonly Row[],
  read: (row: Row) => TurnFileRow,
): ReadonlyMap<string, Row> {
  const answers = new Map<string, Row>();
  let above: { row: Row; facts: TurnFileRow } | undefined;
  for (const row of rows) {
    const facts = read(row);
    if (facts.role === "answer") above = { row, facts };
    else if (
      facts.role === "files" &&
      above !== undefined &&
      facts.turnId !== undefined &&
      facts.turnId === above.facts.turnId &&
      Date.parse(facts.createdAt ?? "") <= Date.parse(above.facts.createdAt ?? "")
    )
      answers.set(row.id, above.row);
    else above = undefined;
  }
  return answers;
}
