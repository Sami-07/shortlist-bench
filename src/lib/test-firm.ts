import type { Firm } from "./firm";

// A hand-made firm for tests. Only Mei Tanaka (3) was VP Engineering at a Series B fintech between
// 2019 and 2022, so she is T1's whole answer key. Lars Jensen (2) is a near-miss: his fintech is
// truly Series C, though the visible record does not say so.
export const fixture: Firm = {
  seed: 0,
  companies: [
    { id: 1, industry: "fintech", stage: "Series B" },
    { id: 2, industry: "fintech", stage: "Series C" },
    { id: 3, industry: "healthtech", stage: "Series C" },
    { id: 4, industry: "martech", stage: "Seed" },
  ],
  people: [
    { id: 1, seats: [{ function: "Sales", level: "VP", companyId: 4, startYear: 2018, endYear: null }] },
    { id: 2, seats: [{ function: "Engineering", level: "VP", companyId: 2, startYear: 2020, endYear: null }] },
    {
      id: 3,
      seats: [
        { function: "Engineering", level: "VP", companyId: 1, startYear: 2019, endYear: 2022 },
        { function: "Engineering", level: "C-level", companyId: 3, startYear: 2022, endYear: null },
      ],
    },
    { id: 4, seats: [{ function: "Marketing", level: "Director", companyId: 4, startYear: 2021, endYear: null }] },
  ],
  visible: {
    companies: [
      { id: 1, name: "Kestrel Labs", industry: "fintech", stage: "Series B" },
      { id: 2, name: "Garnet Systems", industry: "fintech", stage: null },
      { id: 3, name: "Ochre Works", industry: "healthtech", stage: "Series C" },
      { id: 4, name: "Umber Digital", industry: "martech", stage: null },
    ],
    people: [
      {
        id: 1,
        name: "Amara Okafor",
        headline: "VP Sales at Umber Digital",
        workHistory: [{ companyId: 4, title: "VP Sales", startYear: 2018, endYear: null }],
      },
      {
        id: 2,
        name: "Lars Jensen",
        headline: "Head of Engineering at Garnet Systems",
        workHistory: [{ companyId: 2, title: "Head of Engineering", startYear: 2020, endYear: null }],
      },
      {
        id: 3,
        name: "Mei Tanaka",
        headline: "CTO at Ochre Works",
        workHistory: [
          { companyId: 1, title: "VP Engineering", startYear: 2019, endYear: 2022 },
          { companyId: 3, title: "CTO", startYear: 2022, endYear: null },
        ],
      },
      {
        id: 4,
        name: "Rosa Silva",
        headline: "Director of Marketing at Umber Digital",
        workHistory: [{ companyId: 4, title: "Director of Marketing", startYear: 2021, endYear: null }],
      },
    ],
  },
};
