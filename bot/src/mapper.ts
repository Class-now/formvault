// Map form questions to T3N profile fields. Claude only sees the QUESTIONS,
// never the user's answers — the answers stay in the T3N enclave.
import Anthropic from "@anthropic-ai/sdk";
import type { Question } from "./forms.ts";

export const PROFILE_FIELDS = [
  "first_name",
  "last_name",
  "country_of_residence",
  "address",
  "email_address",
  "phone_number",
  "role",
  "date_of_birth",
  "gender",
  "verified_contacts.email.value",
] as const;

export interface FieldMap {
  entry: string;
  profile?: string;
  text?: string;
}

const RULES: [RegExp, string][] = [
  [/e-?mail|メール/i, "verified_contacts.email.value"],
  [/first name|given name|名$|下の名前/i, "first_name"],
  [/last name|family name|surname|姓/i, "last_name"],
  [/phone|tel|電話/i, "phone_number"],
  [/address|住所/i, "address"],
  [/country|国/i, "country_of_residence"],
  [/birth|生年月日/i, "date_of_birth"],
  [/role|occupation|job|職業|所属/i, "role"],
];

/** Offline fallback (also used when no ANTHROPIC_API_KEY is set). */
export function heuristicMap(qs: Question[]): FieldMap[] {
  return qs.map((q) => {
    const hit = RULES.find(([re]) => re.test(q.title));
    return hit ? { entry: q.entry, profile: hit[1] } : { entry: q.entry, text: "" };
  });
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["fields"],
  properties: {
    fields: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["entry", "profile", "draft"],
        properties: {
          entry: { type: "string" },
          profile: { type: "string", enum: [...PROFILE_FIELDS, "none"] },
          draft: { type: "string" },
        },
      },
    },
  },
} as const;

export async function llmMap(qs: Question[], userHint = ""): Promise<FieldMap[]> {
  if (!process.env.ANTHROPIC_API_KEY) return heuristicMap(qs);
  const client = new Anthropic();
  const res = await client.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 4000,
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    system:
      "You map Google Form questions to fields of the user's private identity profile. " +
      "Choose a profile field only when the question asks for exactly that personal datum. " +
      "Otherwise set profile to \"none\" and write a short, neutral draft answer (no personal data; " +
      "for choice questions pick one of the options verbatim, or leave empty if unsure).",
    messages: [{ role: "user", content: JSON.stringify({ questions: qs, note_from_user: userHint }) }],
  } as any);
  if ((res as any).stop_reason === "refusal") return heuristicMap(qs);
  const text = res.content.find((b: any) => b.type === "text") as { text: string } | undefined;
  const out = JSON.parse(text?.text ?? "{\"fields\":[]}") as { fields: { entry: string; profile: string; draft: string }[] };
  return qs.map((q) => {
    const f = out.fields.find((x) => x.entry === q.entry);
    if (f && f.profile !== "none") return { entry: q.entry, profile: f.profile };
    return { entry: q.entry, text: f?.draft ?? "" };
  });
}
