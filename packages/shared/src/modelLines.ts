/** Fork: a model line, such as "claude-opus", is every version of one model. */

const isVersion = (part: string) => /^(?:v?\d+(?:p\d+)?)$/.test(part);
const parts = (slug: string) =>
  slug
    .slice(slug.lastIndexOf("/") + 1)
    .toLowerCase()
    .split(/[-.]/)
    .filter((part) => part.length > 0);

/** `proxy/deepseek-v4p1-flash-1214` is in "deepseek-flash", `gpt-6.3-astra` in "gpt-astra". */
export function modelLine(slug: string): string {
  const words = parts(slug).filter((part) => !isVersion(part));
  // Google names Gemini releases without an order, so they all are one line.
  if (words[0] === "gemini" && !words.includes("orchestrator")) return "gemini";
  return words.join("-");
}

/** Whether version numbers tell which model of the line is newest. */
export const isVersionedLine = (line: string) => line !== "gemini";

const version = (slug: string) =>
  parts(slug)
    .filter(isVersion)
    .flatMap((part) => part.replace(/^v/, "").split("p").map(Number));

/** The models of one line, newest version first. */
export function modelsOfLine(slugs: ReadonlyArray<string>, line: string): ReadonlyArray<string> {
  const newestFirst = (left: string, right: string) => {
    const [a, b] = [version(left), version(right)];
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
      const difference = (b[index] ?? 0) - (a[index] ?? 0);
      if (difference !== 0) return difference;
    }
    return 0;
  };
  const members = slugs.filter((slug) => modelLine(slug) === line);
  return isVersionedLine(line) ? members.sort(newestFirst) : members;
}

const WORDS: Record<string, string> = { gpt: "GPT", glm: "GLM", deepseek: "DeepSeek" };

/** "Claude Opus" for "claude-opus". */
export const modelLineName = (line: string) =>
  line
    .split("-")
    .map((word) => WORDS[word] ?? word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
