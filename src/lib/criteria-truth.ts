import { indexFacts, matchesRule, type Rule } from "./briefs";
import type { CompanyFacts, HiddenFacts, PersonFacts, Seat } from "./facts";
import type { Criterion } from "./funnel-criteria";
import type { CriteriaTruth, SearchDetail } from "./search-detail";

// The scorer's side of the criteria check: whether each criterion the check judged is true by
// hidden facts, and how often the check agreed. Pipelines never run this: their login cannot read
// hidden facts.

export type TruthFacts = { people: Map<number, PersonFacts>; companies: Map<number, CompanyFacts>; index: ReturnType<typeof indexFacts> };

export function truthFacts(facts: HiddenFacts): TruthFacts {
  return {
    people: new Map(facts.people.map((person) => [person.id, person])),
    companies: new Map(facts.companies.map((company) => [company.id, company])),
    index: indexFacts(facts),
  };
}

// The truth of every checked person's criteria in a search of this brief's rule.
export function searchTruth(detail: SearchDetail, rule: Rule, facts: TruthFacts): CriteriaTruth {
  return detail.checked.map(({ personId }) => {
    const person = facts.people.get(personId);
    if (!person) throw new Error(`Person ${personId} is not in the hidden facts`);
    return { personId, truth: criteriaTruth(detail.criteria, person, rule, facts) };
  });
}

// Whether each criterion is true of the person, or null where that cannot be told.
//
// The seat criteria (years, function, level and the company's details) describe one job, so they
// are judged together, as the check is told to: against the jobs that meet every must-have one,
// or, when none does, the jobs that meet the most of them. A criterion those jobs disagree on is
// null. Company details are the company's true ones, even where the visible record lacks them.
//
// The other criteria are judged by the brief's own condition of the same kind (relocation,
// availability, pay, the job wanted next, a past search), since the parsed value is the search's
// own words. A criterion the brief has no condition for, or "other", is null.
export function criteriaTruth(criteria: Criterion[], person: PersonFacts, rule: Rule, facts: TruthFacts): (boolean | null)[] {
  const meets = (criterion: Criterion, seat: Seat) => seatMeets(criterion, seat, facts.companies);
  const mustHaves = criteria.filter((criterion) => criterion.kind === "structured" && criterion.mustHave);
  const full = person.seats.filter((seat) => mustHaves.every((criterion) => meets(criterion, seat)));
  const metCount = (seat: Seat) => mustHaves.filter((criterion) => meets(criterion, seat)).length;
  const most = Math.max(0, ...person.seats.map(metCount));
  const closest = person.seats.filter((seat) => metCount(seat) === most);

  return criteria.map((criterion) => {
    if (criterion.kind === "structured") {
      if (full.length > 0) return full.some((seat) => meets(criterion, seat));
      const meeting = closest.filter((seat) => meets(criterion, seat)).length;
      if (meeting === closest.length) return true;
      return meeting === 0 ? false : null;
    }
    const part = rulePart(criterion.field, rule);
    return part === null ? null : matchesRule(part, person, facts.index);
  });
}

export function seatMeets(criterion: Criterion, seat: Seat, companies: Map<number, CompanyFacts>): boolean {
  const company = companies.get(seat.companyId);
  if (!company) throw new Error(`Company ${seat.companyId} is not in the hidden facts`);
  const { value } = criterion;
  switch (criterion.field) {
    case "years":
      return value.some((years) => {
        if (years === "current") return seat.endYear === null;
        const [from, to] = years.split("-").map(Number);
        return from !== undefined && to !== undefined && seat.startYear <= to && (seat.endYear ?? Infinity) >= from;
      });
    case "function":
      return value.includes(seat.function);
    case "level":
      return value.includes(seat.level);
    case "industry":
      return value.includes(company.industry);
    case "funding_stage":
      return company.stage !== null && value.includes(company.stage);
    case "ownership":
      return value.includes(company.ownership);
    case "revenue":
      return value.includes(company.revenue);
    case "headcount":
      return value.includes(company.headcount);
    case "headquarters":
      return value.some((city) => city.toLowerCase() === company.hq.toLowerCase());
    default:
      throw new Error(`${criterion.field} is not a field of a seat`);
  }
}

// The brief's condition of the criterion's kind, as a rule of its own, or null when it has none.
function rulePart(field: Criterion["field"], rule: Rule): Rule | null {
  switch (field) {
    case "relocation":
      return rule.relocatesTo === undefined ? null : { relocatesTo: rule.relocatesTo };
    case "availability":
      return rule.availability === undefined ? null : { availability: rule.availability };
    case "pay":
      return rule.payUnderK === undefined ? null : { payUnderK: rule.payUnderK };
    case "next_role":
      return rule.wantsNext === undefined ? null : { wantsNext: rule.wantsNext };
    case "past_search":
      return rule.candidacy === undefined ? null : { candidacy: rule.candidacy };
    default:
      return null;
  }
}

export type FactAgreement = { field: Criterion["field"]; scored: number; agree: number; falsePass: number; falseFail: number; unscored: number };

// How often the check's pass or fail agreed with the hidden facts, per criterion field, over the
// people it checked. This is not the check's accuracy alone: a criterion the parser got wrong, or
// a company detail the visible record does not show, also counts against it. People whose check
// was refused, cut off or failed have no verdicts, so they are left out.
export function factAgreement(detail: SearchDetail, truth: CriteriaTruth): FactAgreement[] {
  const byField = new Map<Criterion["field"], FactAgreement>();
  for (const person of detail.checked) {
    if (person.outcome !== "checked") continue;
    const known = truth.find((entry) => entry.personId === person.personId);
    if (!known) throw new Error(`No truth for checked person ${person.personId}`);
    detail.criteria.forEach((criterion, i) => {
      const result = person.results[i];
      const isTrue = known.truth[i];
      if (!result || isTrue === undefined) throw new Error(`Person ${person.personId} has no result or truth for criterion ${i + 1}`);
      const tally = byField.get(criterion.field) ?? { field: criterion.field, scored: 0, agree: 0, falsePass: 0, falseFail: 0, unscored: 0 };
      if (isTrue === null) tally.unscored++;
      else {
        tally.scored++;
        if (result.pass === isTrue) tally.agree++;
        else if (result.pass) tally.falsePass++;
        else tally.falseFail++;
      }
      byField.set(criterion.field, tally);
    });
  }
  return [...byField.values()];
}
