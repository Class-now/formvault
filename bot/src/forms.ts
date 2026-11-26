// Read a public Google Form's questions from its HTML (FB_PUBLIC_LOAD_DATA_).
// No login, no PII: only the question titles and their entry ids.

export interface Question {
  entry: string; // "entry.123456"
  title: string;
  help: string;
  kind: "text" | "paragraph" | "choice" | "other";
  options: string[];
  required: boolean;
}

export interface ParsedForm {
  formId: string;
  title: string;
  questions: Question[];
}

const KIND: Record<number, Question["kind"]> = { 0: "text", 1: "paragraph", 2: "choice", 3: "choice", 4: "choice" };

export function formIdFromUrl(url: string): string | null {
  const m = url.match(/docs\.google\.com\/forms\/d\/e\/([A-Za-z0-9_-]+)/);
  return m ? m[1] : null;
}

export function parseFormHtml(formId: string, html: string): ParsedForm {
  const m = html.match(/FB_PUBLIC_LOAD_DATA_\s*=\s*(\[[\s\S]*?\]);\s*<\/script>/);
  if (!m) throw new Error("not a public Google Form (FB_PUBLIC_LOAD_DATA_ missing)");
  const data = JSON.parse(m[1]);
  const items: unknown[] = data?.[1]?.[1] ?? [];
  const questions: Question[] = [];
  for (const it of items as any[]) {
    const inputs = it?.[4];
    if (!Array.isArray(inputs) || inputs.length === 0) continue; // section headers, images
    const input = inputs[0];
    questions.push({
      entry: `entry.${input[0]}`,
      title: String(it[1] ?? ""),
      help: String(it[2] ?? ""),
      kind: KIND[it[3] as number] ?? "other",
      options: Array.isArray(input[1]) ? input[1].map((o: any[]) => String(o[0])) : [],
      required: input[2] === 1,
    });
  }
  return { formId, title: String(data?.[1]?.[8] ?? data?.[3] ?? "Untitled form"), questions };
}

export async function fetchForm(url: string): Promise<ParsedForm> {
  const id = formIdFromUrl(url);
  if (!id) throw new Error("send a docs.google.com/forms/d/e/<id>/viewform link");
  const res = await fetch(`https://docs.google.com/forms/d/e/${id}/viewform`);
  if (!res.ok) throw new Error(`form fetch failed: HTTP ${res.status}`);
  return parseFormHtml(id, await res.text());
}
