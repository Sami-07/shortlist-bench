// Fixed lists the generator picks from. An LLM may suggest entries, but the seeded generator does
// all the picking, so the same seed always gives the same firm.

// First names, split by the form of surname they take: a Slavic surname has a masculine and a
// feminine form ("Petrov", "Petrova").
export const FEMININE_FIRST_NAMES = [
  "Aaliyah", "Aiko", "Amara", "Ananya", "Anika", "Astrid", "Beatriz", "Camille", "Chiara", "Chloe",
  "Dara", "Deepa", "Elena", "Emily", "Fatima", "Grace", "Hannah", "Ines", "Ingrid", "Jia",
  "Julia", "Kavya", "Laura", "Leila", "Mai", "Maria", "Mei", "Mira", "Nadia", "Nia",
  "Olga", "Priya", "Rania", "Rosa", "Ruth", "Sana", "Sofia", "Thandiwe", "Uma", "Valentina",
  "Yara", "Zoe", "Abena", "Agnes", "Alina", "Ayesha", "Bianca", "Celine", "Clara", "Dalia",
  "Divya", "Efua", "Elif", "Eszter", "Farah", "Greta", "Helena", "Ifeoma", "Irene", "Jana",
  "Katarina", "Lena", "Lina", "Lucia", "Marta", "Maya", "Mina", "Noor", "Petra", "Renata",
  "Riya", "Saanvi", "Salma", "Selin", "Shreya", "Simone", "Stella", "Tamara", "Vera", "Wanjiru",
  "Yasmin", "Yuki", "Zainab",
];

export const MASCULINE_FIRST_NAMES = [
  "Adebayo", "Alejandro", "Andrei", "Arjun", "Bilal", "Carlos", "Chen", "Daniel", "Diego", "Emeka",
  "Erik", "Felix", "Hiro", "Ibrahim", "Isaac", "Jamal", "Javier", "Jonas", "Kenji", "Kwame",
  "Lars", "Lucas", "Marcus", "Mateo", "Naveen", "Nikolai", "Noah", "Omar", "Rafael", "Rahul",
  "Sahil", "Samuel", "Soren", "Tariq", "Tomas", "Vikram", "Wei", "Yusuf", "Adrian", "Akira",
  "Amir", "Anders", "Benedikt", "Bongani", "Caio", "Chidi", "Damian", "Dmitri", "Eamon", "Femi",
  "Gabriel", "Hamid", "Imran", "Joao", "Joon", "Kai", "Karim", "Kofi", "Leon", "Luca",
  "Magnus", "Malik", "Matteo", "Mehmet", "Nils", "Oskar", "Paolo", "Pedro", "Quentin", "Rajesh",
  "Ronan", "Santiago", "Siddharth", "Teodor", "Tobias", "Viktor", "Xavier",
];

// Surnames in their masculine form where the language has two.
export const LAST_NAMES = [
  "Abara", "Adeyemi", "Alvarez", "Andersen", "Bakshi", "Bergstrom", "Bianchi", "Brennan", "Castillo", "Chandra",
  "Chowdhury", "Costa", "Dahl", "Delacroix", "Dimitrov", "Eriksen", "Farouk", "Fernandes", "Fischer", "Gallagher",
  "Garcia", "Haddad", "Hargrove", "Hayashi", "Iyer", "Jaramillo", "Jensen", "Kamau", "Kapoor", "Kowalski",
  "Kruger", "Lindqvist", "Lombardi", "Lund", "Mahlangu", "Mansour", "Marchetti", "Mehta", "Mensah", "Moreau",
  "Morales", "Nakamura", "Nair", "Novak", "Nwosu", "Okafor", "Olsen", "Ortega", "Osei", "Petrov",
  "Pillai", "Quintero", "Rahman", "Reddy", "Rossi", "Sato", "Schmidt", "Sharma", "Silva", "Sokolov",
  "Soto", "Sundberg", "Tanaka", "Thakur", "Torres", "Ueda", "Vasquez", "Varga", "Verma", "Volkov",
  "Wagner", "Walsh", "Watanabe", "Weber", "Whitfield", "Xu", "Yamamoto", "Yilmaz", "Zhang", "Zielinski",
  "Achterberg", "Agarwal", "Aguilar", "Ahmadi", "Albrecht", "Antonelli", "Asante", "Banerjee", "Barros", "Bauer",
  "Becker", "Bose", "Caldwell", "Carvalho", "Cho", "Dalton", "Das", "Diallo", "Dubois", "Ekstrom",
  "Engel", "Farrell", "Figueroa", "Fong", "Fuentes", "Ghosh", "Halvorsen", "Hartmann", "Holm", "Hughes",
  "Ibarra", "Ivanov", "Jovanovic", "Kaur", "Keller", "Kim", "Koh", "Larsen", "Leclerc", "Lim",
  "Lungu", "Maddox", "Malhotra", "Mendez", "Moyo", "Murphy", "Nakashima", "Ndlovu", "Nielsen", "Novotny",
  "O'Brien", "Ogunleye", "Okonkwo", "Park", "Patel", "Pereira", "Petrovic", "Quinn", "Rao", "Reyes",
  "Richter", "Romero", "Saito", "Santos", "Schneider", "Sen", "Shah", "Simmons", "Sorensen", "Suzuki",
  "Tan", "Toure", "Vogel", "Wolff", "Wong", "Yadav", "Yoon", "Zamora", "Zimmermann", "Akhtar",
];

// The feminine form of each surname above that has one.
export const FEMININE_SURNAMES: Record<string, string> = {
  Dimitrov: "Dimitrova",
  Ivanov: "Ivanova",
  Kowalski: "Kowalska",
  Novotny: "Novotna",
  Petrov: "Petrova",
  Sokolov: "Sokolova",
  Volkov: "Volkova",
};

// Full names of well-known real people that the name lists above can make. No person gets one.
export const FAMOUS_PEOPLE = [
  "Akira Suzuki", "Anders Holm", "Arjun Kapoor", "Arjun Reddy", "Chloe Kim", "Daniel Kim", "Deepa Mehta", "Diego Costa",
  "Diego Garcia", "Diego Reyes", "Diego Torres", "Emeka Okafor", "Emily Hughes", "Erik Larsen", "Gabriel Garcia", "Grace Park",
  "Hiro Yamamoto", "Jana Novotna", "Joon Park", "Julia Fischer", "Lars Olsen", "Lucas Silva", "Mira Nair", "Nadia Petrova",
  "Nikolai Petrov", "Olga Petrova", "Paolo Rossi", "Pedro Alvarez", "Rahul Bose", "Rahul Sharma", "Riya Sen", "Rosa Park",
  "Siddharth Malhotra", "Sofia Reyes", "Tobias Wolff", "Valentina Rossi", "Vera Volkova", "Vikram Chandra", "Viktor Ivanov",
];

// A company name is an invented first word and a suffix, for example "Kestrelmead Labs". Each
// company gets its own first word, so no two companies share one. The first words are the single
// words below and every joining of a start and an end, for example "Kestrel" and "mead".
// Words that are, or start, well-known company names (Sycamore, Cypress, Orchard, Marlowe, Corvid,
// Verdant, Stillwater, Ravelin, Rowan, Thistle, Alder) were taken out, and joinings that make one
// are on the blocklist.
export const COMPANY_WORDS = [
  "Ashgrove", "Basalt", "Bellmont", "Birchway", "Bramble", "Briar", "Calder", "Cinder", "Copperline",
  "Cragmoor", "Dovecote", "Dunmore", "Eastwick", "Elderglen", "Elmstead", "Emberly", "Fairmoor",
  "Fallowby", "Fernhill", "Flintrock", "Foxglove", "Garnet", "Glenrow", "Gorsemoor", "Halden", "Harrowgate", "Hawthorn",
  "Highmoor", "Hollin", "Ironbark", "Ivybridge", "Kelpie", "Kestrel", "Larkspur", "Lindell", "Loamwick", "Lowfield",
  "Millbrook", "Moorfield", "Nettle", "Oakhurst", "Ochre", "Pebblestone", "Pinecrest", "Quarry",
  "Quillon", "Redfern", "Rookwood", "Saltmarsh", "Sedgefield", "Silverbirch", "Sorrel",
  "Stonebridge", "Tamarind", "Thornbury", "Umber", "Wexley", "Wrenfield", "Yarrow",
  "Amberley", "Coldharbour", "Dunlin", "Fellgate", "Galeforth", "Heronmere", "Kingsmere", "Lanthorn", "Merrowby", "Rushmere",
  "Sallowby", "Tidewell", "Whinmoor", "Ashcombe", "Brackwater", "Cobbleford", "Larchmere", "Wintergill",
];

export const COMPANY_WORD_STARTS = [
  "Alder", "Amber", "Ash", "Birch", "Bracken", "Bram", "Briar", "Calder", "Cinder", "Cobble",
  "Copper", "Crag", "Dove", "Dun", "Elder", "Elm", "Ember", "Fallow", "Fen", "Fern",
  "Finch", "Flint", "Fox", "Glen", "Gorse", "Hart", "Hawk", "Hazel", "Heath", "Heron",
  "Holly", "Holm", "Iron", "Ivy", "Kestrel", "Lark", "Linden", "Mallow", "Marl", "Merrow",
  "Mill", "Moss", "Nettle", "Oak", "Pebble", "Plover", "Quill", "Raven", "Reed", "Rook",
  "Rowan", "Rush", "Rye", "Sable", "Sallow", "Sedge", "Sloe", "Sorrel", "Stone", "Swallow",
  "Tarn", "Teal", "Teasel", "Thistle", "Thorn", "Tide", "Whin", "Willow", "Winter", "Wren",
  "Yarrow", "Yew",
];

export const COMPANY_WORD_ENDS = [
  "beck", "bourne", "brook", "bury", "by", "cliff", "combe", "cote", "croft", "cross",
  "dale", "den", "fell", "field", "ford", "garth", "gate", "gill", "grove", "hall",
  "ham", "haven", "hithe", "holt", "hurst", "lade", "lea", "leigh", "ley", "low",
  "mead", "mere", "mont", "moor", "more", "ridge", "shaw", "stead", "stow", "thorpe",
  "ton", "vale", "way", "well", "wick", "wold", "wood", "worth",
];

export const COMPANY_SUFFIXES = [
  "Labs", "Systems", "Works", "Software", "Technologies", "Group", "Analytics", "Networks", "Dynamics", "Solutions",
  "Cloud", "Digital", "Platforms", "Logic", "Metrics", "Stack", "Forge", "Grid", "Bridge",
  "Data", "Point", "Path", "Wave", "Field", "Peak", "Base", "Shift", "Loop", "Core",
  "Scale", "Sphere", "Hub", "Spark", "Flow", "Craft", "Mark", "Light", "Gate", "Sense",
  "Link", "Track", "Line", "Ware", "Tech",
];

// Well-known real companies, and other famous names a joining of a start and an end can make
// (Hollywood, Winterfell). No generated company name may equal one, or contain a word that equals
// a one-word name here.
export const REAL_COMPANY_BLOCKLIST = [
  "Adobe", "Adyen", "Affirm", "Airbnb", "Airtable", "Alphabet", "Amazon", "American Express", "Amplitude", "Anthropic",
  "Apple", "Arista Networks", "Asana", "Atlassian", "Block", "Box", "Braze", "Brex", "Calendly", "Canva",
  "Carta", "Cerner", "Checkout.com", "Chime", "Circle", "Cisco", "ClickUp", "Cloudflare", "Cobalt", "Coinbase",
  "Cohere", "Confluent", "CoreWeave", "CrowdStrike", "Databricks", "Datadog", "Deel", "Delta", "DoorDash", "Dropbox",
  "eBay", "Elastic", "Epic", "Etsy", "Facebook", "Figma", "Flexport", "Fortinet", "FourKites", "Gemini",
  "GitHub", "GitLab", "Goldman Sachs", "Google", "Greenhouse", "Gusto", "HashiCorp", "Hims", "HubSpot", "Hugging Face",
  "IBM", "Instacart", "Intel", "Intercom", "Iterable", "JPMorgan", "Juniper", "Juniper Networks", "Klarna", "Klaviyo",
  "Kraken", "Lambda", "Lever", "Linear", "Loom", "Lyft", "Mailchimp", "Marketo", "Marqeta", "Mastercard",
  "Mercury", "Meridian", "Meta", "Microsoft", "Miro", "Mistral", "Mixpanel", "Monday", "MongoDB", "Monzo",
  "Netflix", "Netlify", "Notion", "Nubank", "Nvidia", "Okta", "OpenAI", "Oracle", "Oscar", "Palantir",
  "Palo Alto Networks", "PayPal", "Pilot", "Pinecone", "Plaid", "Project44", "Ramp", "Retool", "Revolut", "Ripple",
  "Rippling", "Robinhood", "Salesforce", "Samsara", "SAP", "Scale AI", "Segment", "SentinelOne", "Shopify", "Slack",
  "Slate", "Snowflake", "Snyk", "SoFi", "Square", "Stripe", "Supabase", "Teladoc", "Tempus", "Toast",
  "Twilio", "Uber", "Vale", "Venmo", "Vercel", "Visa", "Wayfair", "Weaviate", "Wise", "Wiz",
  "Workday", "Zendesk", "Zocdoc", "Zoom", "Zscaler", "Sycamore", "Cypress", "Orchard", "Marlowe", "Corvid",
  "Verdant", "Stillwater", "Signal", "Grammarly", "Gong", "Outreach", "Lattice", "Vanta", "Drata", "Postman",
  "Ravelin", "Rowan", "Thistle", "Alder", "Ashley", "Oakley", "Hollywood", "Hartford", "Hartley", "Thornton",
  "Foxton", "Foxtons", "Foxwood", "Stonegate", "Stoneridge", "Ironwood", "Fenway", "Fenwick", "Winterfell", "Rushmore",
  "Copperfield", "Sedgewick", "Sedgwick", "Dunhill", "Pebblebrook", "Glencore", "Aldermore", "Ashmore", "Ashridge",
  "Lindenwood",
];

// The fictional recruiters who write notes, each with a writing style for the notes model to imitate.
export const RECRUITERS = [
  {
    name: "Dana Whitlock",
    style: "terse. Clipped half sentences, no greeting, few full stops. Heavy abbreviations such as w/, re, cand, conv, f/u, tbh, gd, prob, def. Reads like a private jotting, a string of short observations that still runs to 50 words or more",
  },
  {
    name: "Priyanka Rowe",
    style: "chatty and warm. Full, friendly sentences, the odd exclamation mark, and small talk about family, pets, food or a holiday. Says how the conversation felt",
  },
  {
    name: "Tom Okafor-Hale",
    style: "fast and typo-prone. All lowercase, run-on sentences joined with commas, and a few slips in ordinary words (teh, alot, definately, recieve), never in names, titles, numbers or fact words",
  },
  {
    name: "Margit Sandvik",
    style: "formal and structured. Short labelled lines such as 'Summary:', 'Current:', 'Status:', 'Comp:', 'Impression:', with a label only for something the note actually says, each line a full sentence or two. British spelling, a line of impressions of the person, no chit-chat beyond that",
  },
  {
    name: "Jules Carrow",
    style: "casual shorthand. First names only, lots of pronouns, arrows (->) and dashes between thoughts, the odd 'fwiw' or 'imo'",
  },
  {
    name: "Ravi Menon-Clarke",
    style: "plain, neutral summaries in complete sentences and the past tense, such as 'Spoke with ...' and 'He mentioned ...'. Calm and precise",
  },
] as const;
