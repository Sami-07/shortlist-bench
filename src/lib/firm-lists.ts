// Fixed lists the generator picks from. An LLM may suggest entries, but the seeded generator does
// all the picking, so the same seed always gives the same firm.

export const FIRST_NAMES = [
  "Aaliyah", "Adebayo", "Aiko", "Alejandro", "Amara", "Ananya", "Andrei", "Anika", "Arjun", "Astrid",
  "Beatriz", "Bilal", "Camille", "Carlos", "Chen", "Chiara", "Chloe", "Daniel", "Dara", "Deepa",
  "Diego", "Elena", "Emeka", "Emily", "Erik", "Fatima", "Felix", "Grace", "Hannah", "Hiro",
  "Ibrahim", "Ines", "Ingrid", "Isaac", "Jamal", "Javier", "Jia", "Jonas", "Julia", "Kavya",
  "Kenji", "Kwame", "Lars", "Laura", "Leila", "Lucas", "Mai", "Marcus", "Maria", "Mateo",
  "Mei", "Mira", "Nadia", "Naveen", "Nia", "Nikolai", "Noah", "Olga", "Omar", "Priya",
  "Rafael", "Rahul", "Rania", "Rosa", "Ruth", "Sahil", "Samuel", "Sana", "Sofia", "Soren",
  "Tariq", "Thandiwe", "Tomas", "Uma", "Valentina", "Vikram", "Wei", "Yara", "Yusuf", "Zoe",
  "Abena", "Adrian", "Agnes", "Akira", "Alina", "Amir", "Anders", "Ayesha", "Benedikt", "Bianca",
  "Bongani", "Caio", "Celine", "Chidi", "Clara", "Dalia", "Damian", "Divya", "Dmitri", "Eamon",
  "Efua", "Elif", "Eszter", "Farah", "Femi", "Gabriel", "Greta", "Hamid", "Helena", "Ifeoma",
  "Imran", "Irene", "Jana", "Joao", "Joon", "Kai", "Karim", "Katarina", "Kofi", "Lena",
  "Leon", "Lina", "Luca", "Lucia", "Magnus", "Malik", "Marta", "Matteo", "Maya", "Mehmet",
  "Mina", "Nils", "Noor", "Oskar", "Paolo", "Pedro", "Petra", "Quentin", "Rajesh", "Renata",
  "Riya", "Ronan", "Saanvi", "Salma", "Santiago", "Selin", "Shreya", "Simone", "Siddharth", "Stella",
  "Tamara", "Teodor", "Tobias", "Vera", "Viktor", "Wanjiru", "Xavier", "Yasmin", "Yuki", "Zainab",
];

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
  "Ibarra", "Ivanova", "Jovanovic", "Kaur", "Keller", "Kim", "Koh", "Larsen", "Leclerc", "Lim",
  "Lungu", "Maddox", "Malhotra", "Mendez", "Moyo", "Murphy", "Nakashima", "Ndlovu", "Nielsen", "Novotny",
  "O'Brien", "Ogunleye", "Okonkwo", "Park", "Patel", "Pereira", "Petrovic", "Quinn", "Rao", "Reyes",
  "Richter", "Romero", "Saito", "Santos", "Schneider", "Sen", "Shah", "Simmons", "Sorensen", "Suzuki",
  "Tan", "Toure", "Vogel", "Wolff", "Wong", "Yadav", "Yoon", "Zamora", "Zimmermann", "Akhtar",
];

// A company name is one word from each list, for example "Kestrel Labs". 81 x 44 = 3,564 names,
// fewer once names on the blocklist below are dropped.
// Words that are, or start, well-known company names (Sycamore, Cypress, Orchard, Marlowe, Corvid,
// Verdant, Stillwater) were taken out.
export const COMPANY_WORDS = [
  "Alder", "Ashgrove", "Basalt", "Bellmont", "Birchway", "Bramble", "Briar", "Calder", "Cinder", "Copperline",
  "Cragmoor", "Dovecote", "Dunmore", "Eastwick", "Elderglen", "Elmstead", "Emberly", "Fairmoor",
  "Fallowby", "Fernhill", "Flintrock", "Foxglove", "Garnet", "Glenrow", "Gorsemoor", "Halden", "Harrowgate", "Hawthorn",
  "Highmoor", "Hollin", "Ironbark", "Ivybridge", "Kelpie", "Kestrel", "Larkspur", "Lindell", "Loamwick", "Lowfield",
  "Millbrook", "Moorfield", "Nettle", "Oakhurst", "Ochre", "Pebblestone", "Pinecrest", "Quarry",
  "Quillon", "Ravelin", "Redfern", "Rookwood", "Rowan", "Saltmarsh", "Sedgefield", "Silverbirch", "Sorrel",
  "Stonebridge", "Tamarind", "Thistle", "Thornbury", "Umber", "Wexley", "Wrenfield", "Yarrow",
  "Amberley", "Coldharbour", "Dunlin", "Fellgate", "Galeforth", "Heronmere", "Kingsmere", "Lanthorn", "Merrowby", "Rushmere",
  "Sallowby", "Tidewell", "Whinmoor", "Ashcombe", "Brackwater", "Cobbleford", "Larchmere", "Wintergill",
];

export const COMPANY_SUFFIXES = [
  "Labs", "Systems", "Works", "Software", "Technologies", "Group", "Analytics", "Networks", "Dynamics", "Solutions",
  "Cloud", "Digital", "Platforms", "Logic", "Metrics", "Stack", "Forge", "Grid", "Bridge",
  "Data", "Point", "Path", "Wave", "Field", "Peak", "Base", "Shift", "Loop", "Core",
  "Scale", "Sphere", "Hub", "Spark", "Flow", "Craft", "Mark", "Light", "Gate", "Sense",
  "Link", "Track", "Line", "Ware", "Tech",
];

// Well-known real companies. No generated company name may equal one, or contain a word that
// equals a one-word name here.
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
];

// The fictional recruiters who write notes, each with a writing style for the notes model to imitate.
export const RECRUITERS = [
  { name: "Dana Whitlock", style: "terse, abbreviations, half sentences" },
  { name: "Priyanka Rowe", style: "chatty, warm, small talk about family and travel" },
  { name: "Tom Okafor-Hale", style: "typo-prone, fast, lowercase" },
  { name: "Margit Sandvik", style: "formal and structured, short bullet-like lines" },
  { name: "Jules Carrow", style: "first names only, pronouns, shorthand" },
  { name: "Ravi Menon-Clarke", style: "plain call summaries in full sentences" },
] as const;
