import type { PersonFacts, Seat } from "../lib/facts";
import type { Firm } from "../lib/firm";
import type { VisiblePerson } from "../lib/firm-visible";

const person = (id: number, seats: Seat[]): PersonFacts => ({
  id,
  seats,
  location: "New York",
  relocatesTo: [],
  availability: "settled",
  payFromK: 300,
  wantsNext: { function: seats[0]?.function ?? "Sales", level: "VP" },
  candidacies: [],
});

const visiblePerson = (id: number, name: string, workHistory: VisiblePerson["workHistory"], headline: string): VisiblePerson => ({
  id,
  name,
  headline,
  location: "New York",
  workHistory,
  pastSearches: [],
});

// A hand-made firm for tests. Only Mei Tanaka (3) was VP Engineering at a Series B fintech between
// 2019 and 2022, so she is T1's whole answer key. Lars Jensen (2) is a near-miss: his fintech is
// truly Series C, though the visible record does not say so.
export const fixture: Firm = {
  seed: 0,
  companies: [
    { id: 1, industry: "fintech", stage: "Series B", ownership: "venture-backed", revenue: "$10-50M", headcount: "50 to 199", hq: "New York" },
    { id: 2, industry: "fintech", stage: "Series C", ownership: "venture-backed", revenue: "$50-100M", headcount: "200 to 500", hq: "London" },
    { id: 3, industry: "healthtech", stage: "Series C", ownership: "venture-backed", revenue: "$50-100M", headcount: "200 to 500", hq: "Boston" },
    { id: 4, industry: "martech", stage: "Seed", ownership: "venture-backed", revenue: "under $10M", headcount: "under 50", hq: "Austin" },
  ],
  searches: [],
  people: [
    person(1, [{ function: "Sales", level: "VP", companyId: 4, startYear: 2018, endYear: null }]),
    person(2, [{ function: "Engineering", level: "VP", companyId: 2, startYear: 2020, endYear: null }]),
    person(3, [
      { function: "Engineering", level: "VP", companyId: 1, startYear: 2019, endYear: 2022 },
      { function: "Engineering", level: "C-level", companyId: 3, startYear: 2022, endYear: null },
    ]),
    person(4, [{ function: "Marketing", level: "Director", companyId: 4, startYear: 2021, endYear: null }]),
  ],
  notePlans: [[], [], [], []],
  visible: {
    companies: [
      { id: 1, name: "Kestrel Labs", industry: "fintech", stage: "Series B", ownership: "venture-backed", revenue: "$10-50M", headcount: "50 to 199", hq: "New York" },
      { id: 2, name: "Garnet Systems", industry: "fintech", stage: null, ownership: "venture-backed", revenue: null, headcount: "200 to 500", hq: "London" },
      { id: 3, name: "Ochre Works", industry: "healthtech", stage: "Series C", ownership: "venture-backed", revenue: "$50-100M", headcount: "200 to 500", hq: "Boston" },
      { id: 4, name: "Umber Digital", industry: "martech", stage: null, ownership: null, revenue: "under $10M", headcount: "under 50", hq: "Austin" },
    ],
    people: [
      visiblePerson(1, "Amara Okafor", [{ companyId: 4, title: "VP Sales", startYear: 2018, endYear: null }], "VP Sales at Umber Digital"),
      visiblePerson(
        2,
        "Lars Jensen",
        [{ companyId: 2, title: "Head of Engineering", startYear: 2020, endYear: null }],
        "Head of Engineering at Garnet Systems",
      ),
      visiblePerson(
        3,
        "Mei Tanaka",
        [
          { companyId: 1, title: "VP Engineering", startYear: 2019, endYear: 2022 },
          { companyId: 3, title: "CTO", startYear: 2022, endYear: null },
        ],
        "CTO at Ochre Works",
      ),
      visiblePerson(4, "Rosa Silva", [{ companyId: 4, title: "Director of Marketing", startYear: 2021, endYear: null }], "Director of Marketing at Umber Digital"),
    ],
  },
  plants: [],
};
