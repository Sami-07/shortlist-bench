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
];

// A company name is one word from each list, for example "Kestrel Labs". 70 x 45 = 3,150 names.
export const COMPANY_WORDS = [
  "Alder", "Ashgrove", "Basalt", "Bellmont", "Birchway", "Bramble", "Briar", "Calder", "Cinder", "Copperline",
  "Corvid", "Cragmoor", "Cypress", "Dovecote", "Dunmore", "Eastwick", "Elderglen", "Elmstead", "Emberly", "Fairmoor",
  "Fallowby", "Fernhill", "Flintrock", "Foxglove", "Garnet", "Glenrow", "Gorsemoor", "Halden", "Harrowgate", "Hawthorn",
  "Highmoor", "Hollin", "Ironbark", "Ivybridge", "Kelpie", "Kestrel", "Larkspur", "Lindell", "Loamwick", "Lowfield",
  "Marlowe", "Millbrook", "Moorfield", "Nettle", "Oakhurst", "Ochre", "Orchard", "Pebblestone", "Pinecrest", "Quarry",
  "Quillon", "Ravelin", "Redfern", "Rookwood", "Rowan", "Saltmarsh", "Sedgefield", "Silverbirch", "Sorrel", "Stillwater",
  "Stonebridge", "Sycamore", "Tamarind", "Thistle", "Thornbury", "Umber", "Verdant", "Wexley", "Wrenfield", "Yarrow",
];

export const COMPANY_SUFFIXES = [
  "Labs", "Systems", "Works", "Software", "Technologies", "Group", "Analytics", "Networks", "Dynamics", "Solutions",
  "Cloud", "Digital", "Platforms", "Logic", "Metrics", "Signal", "Stack", "Forge", "Grid", "Bridge",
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
  "Workday", "Zendesk", "Zocdoc", "Zoom", "Zscaler",
];
