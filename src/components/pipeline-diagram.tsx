import { Fragment } from "react";

type Stage = { name: string; detail: string };

const KEYWORD: Stage = { name: "Keyword search", detail: "Postgres full-text search over every chunk of a person's record" };
const VECTOR: Stage = { name: "Vector search", detail: "Embedding similarity between the search and every chunk" };
const FUSE: Stage = { name: "Fuse rankings", detail: "Reciprocal rank fusion of the keyword and vector rankings" };
const RERANK: Stage = { name: "Rerank", detail: "A reranker reads each of the top 100 people's whole record" };

// The stages of each pipeline, in order. Stages in one inner list run side by side.
export const PIPELINE_STAGES: Record<string, Stage[][]> = {
  keyword: [[KEYWORD]],
  vector: [[VECTOR]],
  hybrid: [[KEYWORD, VECTOR], [FUSE]],
  hybrid_rerank: [[KEYWORD, VECTOR], [FUSE], [RERANK]],
};

// How the run's pipelines build on one another: each row is one pipeline and its stages.
export function PipelineDiagram({ pipelines }: { pipelines: { pipeline: string; label: string }[] }) {
  const rows = pipelines.map(({ pipeline, label }) => {
    const stages = PIPELINE_STAGES[pipeline];
    if (!stages) throw new Error(`The pipeline diagram has no stages for ${pipeline}`);
    return { pipeline, label, stages };
  });
  const used = [...new Set(rows.flatMap((row) => row.stages.flat()))];

  return (
    <div>
      <ol className="space-y-3">
        {rows.map(({ pipeline, label, stages }) => (
          <li key={pipeline} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
            <span className="w-36 shrink-0 text-sm font-medium">{label}</span>
            <div className="flex items-center gap-1.5 sm:flex-wrap sm:gap-2">
              <span className="hidden items-center gap-2 sm:flex">
                <StageChip name="Search" muted />
                <Connector />
              </span>
              {stages.map((step, i) => (
                <Fragment key={step.map((stage) => stage.name).join()}>
                  {i > 0 && <Connector />}
                  <div className="flex flex-col gap-1.5">
                    {step.map((stage) => (
                      <StageChip key={stage.name} name={stage.name} />
                    ))}
                  </div>
                </Fragment>
              ))}
              <span className="hidden items-center gap-2 sm:flex">
                <Connector />
                <StageChip name="Ranked people" muted />
              </span>
            </div>
          </li>
        ))}
      </ol>
      <dl className="mt-6 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
        {used.map((stage) => (
          <div key={stage.name}>
            <dt className="inline font-medium">{stage.name}: </dt>
            <dd className="inline text-muted-foreground">{stage.detail}.</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function StageChip({ name, muted = false }: { name: string; muted?: boolean }) {
  return (
    <span
      className={`rounded-md border px-2.5 py-1 text-xs whitespace-nowrap ${
        muted ? "border-dashed text-muted-foreground" : "border-primary/30 bg-primary/5 text-foreground"
      }`}
    >
      {name}
    </span>
  );
}

// A short line between stages. Its moving sheen is the diagram's one decoration, and it stays
// still for readers who ask for reduced motion.
function Connector() {
  return (
    <>
      <span aria-hidden="true" className="pipeline-flow h-px w-3 shrink-0 sm:w-5" />
      <span className="sr-only">then</span>
    </>
  );
}
