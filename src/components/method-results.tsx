import { CHECK_SETTINGS } from "@/lib/criteria-check";
import { REVIEWS } from "@/lib/full-funnel";
import { JEV_MODEL } from "@/lib/jev";
import type { MethodRun } from "@/lib/method";
import { NOTES_MODEL } from "@/lib/notes-hive";
import { pipelineLabel } from "@/lib/pipelines";
import { formatPercent } from "@/lib/results";

// A model's name as people know it, from the identifier its provider's API takes.
const MODEL_NAMES = new Map<string, string>([
  [CHECK_SETTINGS.haiku.model, "Claude Haiku 5.5"],
  [CHECK_SETTINGS.sonnet.model, "Claude Sonnet 5.5"],
  [NOTES_MODEL, "DeepSeek V4.1 Flash"],
  [JEV_MODEL, "Jev 1.16"],
]);
export const modelName = (id: string) => MODEL_NAMES.get(id) ?? id;

const count = (value: number) => value.toLocaleString("en-US");
const cell = "py-3 pl-4 text-right";

// How often each full funnel's criteria check agrees with the hidden facts in the published run.
export function CheckAgreement({ run }: { run: MethodRun }) {
  const has = (pipeline: string) => run.agreement.some((row) => row.label === pipelineLabel(pipeline));
  const searches = `${run.briefs} ${run.set === "test" ? "test" : "practice"} ${run.briefs === 1 ? "search" : "searches"}`;
  return (
    <>
      <p className="max-w-2xl leading-7 text-muted-foreground">
        In the published run, each answer on one criterion for the first {REVIEWS.fixed.depth} people of each of the{" "}
        {searches} is compared with the hidden facts
        {has("full_funnel_sonnet") ? ", the same people for Haiku and Sonnet" : ""}.
        {has("full_funnel_deepseek") &&
          ` ${pipelineLabel("full_funnel_deepseek")} split the search into criteria and ranked people itself, so its first ${REVIEWS.fixed.depth} are its own.`}{" "}
        Refused, cut-off or failed checks, and criteria whose truth cannot be told, are left out. A misread search or a
        company detail missing from the record also counts against the check, so this is not judging skill alone.
      </p>
      <div role="region" aria-label="How often the AI check agrees with the hidden facts" tabIndex={0} className="relative mt-6 overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">How often the AI check agrees with the hidden facts</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className="sticky left-0 bg-background py-3 pr-4 text-left font-medium">Search method</th>
              {["Agrees", "Answers", "Wrong passes", "Wrong fails"].map((name) => (
                <th key={name} scope="col" className={`${cell} font-medium`}>{name}</th>
              ))}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {run.agreement.map((row) => (
              <tr key={row.label} className="border-b">
                <th scope="row" className="sticky left-0 bg-background py-3 pr-4 text-left font-medium">{row.label}</th>
                <td className={cell}>{formatPercent(row.agree / row.scored)}</td>
                <td className={cell}>{count(row.scored)}</td>
                <td className={cell}>{count(row.falsePass)}</td>
                <td className={cell}>{count(row.falseFail)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
