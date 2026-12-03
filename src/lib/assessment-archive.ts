import type { UserAssessment } from "../types/app.ts";

/** Preserve the complete original even when JSON overhead exceeds a note limit. */
export function assessmentArchiveParts(assessment: UserAssessment, title: string) {
  const characters = Array.from(JSON.stringify(assessment));
  if (characters.length <= 20000) return [{title, content: characters.join("")}];
  const count = Math.ceil(characters.length / 19000);
  const stage = assessment.stage === "initial" ? "inicial" : "final";
  return Array.from({length: count}, (_, index) => ({
    title: `${title} (${stage}, parte ${index + 1} de ${count})`,
    content: characters.slice(index * 19000, (index + 1) * 19000).join(""),
  }));
}
