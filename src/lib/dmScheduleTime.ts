/** Recipient wall time to one UTC instant. DST gaps and overlaps require another time. */
export function localSendInstant(date: string, time: string, timezone: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw new Error('Choose a date and time.')
  const [y, m, d] = date.split('-').map(Number)
  const [h, min] = time.split(':').map(Number)
  const wall = Date.UTC(y, m - 1, d, h, min)
  if (h > 23 || min > 59 || new Date(wall).toISOString().slice(0, 10) !== date) throw new Error('Choose a valid date and time.')
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const wanted = `${date}T${time}`
  const matches: number[] = []
  for (let offset = -840; offset <= 840; offset += 15) {
    const instant = wall + offset * 60000
    const p = Object.fromEntries(fmt.formatToParts(instant).map(x => [x.type, x.value]))
    if (`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}` === wanted) matches.push(instant)
  }
  if (matches.length !== 1) throw new Error('That local time changes with daylight saving. Choose a different time.')
  return new Date(matches[0]).toISOString()
}

export function localSendDate(now: number, timezone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now).map(x => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}`
}

export function sendTimeLabel(at: string, timezone: string): string {
  return `${new Intl.DateTimeFormat('en-GB', { timeZone: timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at))} · ${timezone.replaceAll('_', ' ')}`
}

// Compact [city, region/state, country, iana] index replacing the 1.39 MB city-timezones package.
// Multi-timezone countries/states are intentionally omitted from COUNTRY_TZ / US_STATE_TZ so
// ambiguous locations return null rather than guessing.
type Place = readonly [city: string, region: string, country: string, tz: string]

const PLACES: readonly Place[] = [
  // United States
  ['new york', 'ny|new york', 'us', 'America/New_York'],
  ['new york city', 'ny|new york', 'us', 'America/New_York'],
  ['brooklyn', 'ny|new york', 'us', 'America/New_York'],
  ['manhattan', 'ny|new york', 'us', 'America/New_York'],
  ['boston', 'ma|massachusetts', 'us', 'America/New_York'],
  ['cambridge', 'ma|massachusetts', 'us', 'America/New_York'],
  ['philadelphia', 'pa|pennsylvania', 'us', 'America/New_York'],
  ['pittsburgh', 'pa|pennsylvania', 'us', 'America/New_York'],
  ['washington', 'dc|district of columbia', 'us', 'America/New_York'],
  ['washington dc', 'dc|district of columbia', 'us', 'America/New_York'],
  ['baltimore', 'md|maryland', 'us', 'America/New_York'],
  ['miami', 'fl|florida', 'us', 'America/New_York'],
  ['fort lauderdale', 'fl|florida', 'us', 'America/New_York'],
  ['tampa', 'fl|florida', 'us', 'America/New_York'],
  ['orlando', 'fl|florida', 'us', 'America/New_York'],
  ['jacksonville', 'fl|florida', 'us', 'America/New_York'],
  ['atlanta', 'ga|georgia', 'us', 'America/New_York'],
  ['charlotte', 'nc|north carolina', 'us', 'America/New_York'],
  ['raleigh', 'nc|north carolina', 'us', 'America/New_York'],
  ['durham', 'nc|north carolina', 'us', 'America/New_York'],
  ['charleston', 'sc|south carolina', 'us', 'America/New_York'],
  ['richmond', 'va|virginia', 'us', 'America/New_York'],
  ['arlington', 'va|virginia', 'us', 'America/New_York'],
  ['detroit', 'mi|michigan', 'us', 'America/Detroit'],
  ['columbus', 'oh|ohio', 'us', 'America/New_York'],
  ['cleveland', 'oh|ohio', 'us', 'America/New_York'],
  ['cincinnati', 'oh|ohio', 'us', 'America/New_York'],
  ['indianapolis', 'in|indiana', 'us', 'America/Indiana/Indianapolis'],
  ['newark', 'nj|new jersey', 'us', 'America/New_York'],
  ['jersey city', 'nj|new jersey', 'us', 'America/New_York'],
  ['hoboken', 'nj|new jersey', 'us', 'America/New_York'],
  ['stamford', 'ct|connecticut', 'us', 'America/New_York'],
  ['hartford', 'ct|connecticut', 'us', 'America/New_York'],
  ['providence', 'ri|rhode island', 'us', 'America/New_York'],
  ['portland', 'me|maine', 'us', 'America/New_York'],
  ['chicago', 'il|illinois', 'us', 'America/Chicago'],
  ['austin', 'tx|texas', 'us', 'America/Chicago'],
  ['dallas', 'tx|texas', 'us', 'America/Chicago'],
  ['fort worth', 'tx|texas', 'us', 'America/Chicago'],
  ['houston', 'tx|texas', 'us', 'America/Chicago'],
  ['san antonio', 'tx|texas', 'us', 'America/Chicago'],
  ['minneapolis', 'mn|minnesota', 'us', 'America/Chicago'],
  ['st. paul', 'mn|minnesota', 'us', 'America/Chicago'],
  ['milwaukee', 'wi|wisconsin', 'us', 'America/Chicago'],
  ['madison', 'wi|wisconsin', 'us', 'America/Chicago'],
  ['nashville', 'tn|tennessee', 'us', 'America/Chicago'],
  ['memphis', 'tn|tennessee', 'us', 'America/Chicago'],
  ['new orleans', 'la|louisiana', 'us', 'America/Chicago'],
  ['kansas city', 'mo|missouri', 'us', 'America/Chicago'],
  ['st. louis', 'mo|missouri', 'us', 'America/Chicago'],
  ['saint louis', 'mo|missouri', 'us', 'America/Chicago'],
  ['omaha', 'ne|nebraska', 'us', 'America/Chicago'],
  ['oklahoma city', 'ok|oklahoma', 'us', 'America/Chicago'],
  ['tulsa', 'ok|oklahoma', 'us', 'America/Chicago'],
  ['des moines', 'ia|iowa', 'us', 'America/Chicago'],
  ['denver', 'co|colorado', 'us', 'America/Denver'],
  ['boulder', 'co|colorado', 'us', 'America/Denver'],
  ['colorado springs', 'co|colorado', 'us', 'America/Denver'],
  ['salt lake city', 'ut|utah', 'us', 'America/Denver'],
  ['boise', 'id|idaho', 'us', 'America/Boise'],
  ['albuquerque', 'nm|new mexico', 'us', 'America/Denver'],
  ['el paso', 'tx|texas', 'us', 'America/Denver'],
  ['phoenix', 'az|arizona', 'us', 'America/Phoenix'],
  ['scottsdale', 'az|arizona', 'us', 'America/Phoenix'],
  ['tucson', 'az|arizona', 'us', 'America/Phoenix'],
  ['los angeles', 'ca|california', 'us', 'America/Los_Angeles'],
  ['santa monica', 'ca|california', 'us', 'America/Los_Angeles'],
  ['beverly hills', 'ca|california', 'us', 'America/Los_Angeles'],
  ['san francisco', 'ca|california', 'us', 'America/Los_Angeles'],
  ['oakland', 'ca|california', 'us', 'America/Los_Angeles'],
  ['berkeley', 'ca|california', 'us', 'America/Los_Angeles'],
  ['san jose', 'ca|california', 'us', 'America/Los_Angeles'],
  ['palo alto', 'ca|california', 'us', 'America/Los_Angeles'],
  ['mountain view', 'ca|california', 'us', 'America/Los_Angeles'],
  ['menlo park', 'ca|california', 'us', 'America/Los_Angeles'],
  ['sunnyvale', 'ca|california', 'us', 'America/Los_Angeles'],
  ['cupertino', 'ca|california', 'us', 'America/Los_Angeles'],
  ['san diego', 'ca|california', 'us', 'America/Los_Angeles'],
  ['irvine', 'ca|california', 'us', 'America/Los_Angeles'],
  ['sacramento', 'ca|california', 'us', 'America/Los_Angeles'],
  ['santa barbara', 'ca|california', 'us', 'America/Los_Angeles'],
  ['seattle', 'wa|washington', 'us', 'America/Los_Angeles'],
  ['bellevue', 'wa|washington', 'us', 'America/Los_Angeles'],
  ['redmond', 'wa|washington', 'us', 'America/Los_Angeles'],
  ['portland', 'or|oregon', 'us', 'America/Los_Angeles'],
  ['las vegas', 'nv|nevada', 'us', 'America/Los_Angeles'],
  ['reno', 'nv|nevada', 'us', 'America/Los_Angeles'],
  ['anchorage', 'ak|alaska', 'us', 'America/Anchorage'],
  ['honolulu', 'hi|hawaii', 'us', 'Pacific/Honolulu'],
  // Canada
  ['toronto', 'on|ontario', 'ca', 'America/Toronto'],
  ['ottawa', 'on|ontario', 'ca', 'America/Toronto'],
  ['waterloo', 'on|ontario', 'ca', 'America/Toronto'],
  ['mississauga', 'on|ontario', 'ca', 'America/Toronto'],
  ['london', 'on|ontario', 'ca', 'America/Toronto'],
  ['montreal', 'qc|quebec', 'ca', 'America/Toronto'],
  ['quebec city', 'qc|quebec', 'ca', 'America/Toronto'],
  ['vancouver', 'bc|british columbia', 'ca', 'America/Vancouver'],
  ['victoria', 'bc|british columbia', 'ca', 'America/Vancouver'],
  ['calgary', 'ab|alberta', 'ca', 'America/Edmonton'],
  ['edmonton', 'ab|alberta', 'ca', 'America/Edmonton'],
  ['winnipeg', 'mb|manitoba', 'ca', 'America/Winnipeg'],
  ['halifax', 'ns|nova scotia', 'ca', 'America/Halifax'],
  // UK & Ireland
  ['london', 'england', 'gb', 'Europe/London'],
  ['manchester', 'england', 'gb', 'Europe/London'],
  ['birmingham', 'england', 'gb', 'Europe/London'],
  ['bristol', 'england', 'gb', 'Europe/London'],
  ['leeds', 'england', 'gb', 'Europe/London'],
  ['liverpool', 'england', 'gb', 'Europe/London'],
  ['brighton', 'england', 'gb', 'Europe/London'],
  ['oxford', 'england', 'gb', 'Europe/London'],
  ['cambridge', 'england', 'gb', 'Europe/London'],
  ['reading', 'england', 'gb', 'Europe/London'],
  ['newcastle', 'england', 'gb', 'Europe/London'],
  ['sheffield', 'england', 'gb', 'Europe/London'],
  ['nottingham', 'england', 'gb', 'Europe/London'],
  ['edinburgh', 'scotland', 'gb', 'Europe/London'],
  ['glasgow', 'scotland', 'gb', 'Europe/London'],
  ['cardiff', 'wales', 'gb', 'Europe/London'],
  ['belfast', 'northern ireland', 'gb', 'Europe/London'],
  ['dublin', 'leinster', 'ie', 'Europe/Dublin'],
  ['cork', 'munster', 'ie', 'Europe/Dublin'],
  ['galway', 'connacht', 'ie', 'Europe/Dublin'],
  // Europe
  ['warsaw', 'mazowieckie|masovian', 'pl', 'Europe/Warsaw'],
  ['warszawa', 'mazowieckie|masovian', 'pl', 'Europe/Warsaw'],
  ['krakow', 'malopolskie|lesser poland', 'pl', 'Europe/Warsaw'],
  ['wroclaw', 'dolnoslaskie|lower silesian', 'pl', 'Europe/Warsaw'],
  ['gdansk', 'pomorskie|pomeranian', 'pl', 'Europe/Warsaw'],
  ['poznan', 'wielkopolskie|greater poland', 'pl', 'Europe/Warsaw'],
  ['lodz', 'lodzkie', 'pl', 'Europe/Warsaw'],
  ['katowice', 'slaskie|silesian', 'pl', 'Europe/Warsaw'],
  ['berlin', 'berlin', 'de', 'Europe/Berlin'],
  ['munich', 'bavaria|bayern', 'de', 'Europe/Berlin'],
  ['munchen', 'bavaria|bayern', 'de', 'Europe/Berlin'],
  ['hamburg', 'hamburg', 'de', 'Europe/Berlin'],
  ['frankfurt', 'hesse|hessen', 'de', 'Europe/Berlin'],
  ['cologne', 'north rhine-westphalia|nrw', 'de', 'Europe/Berlin'],
  ['koln', 'north rhine-westphalia|nrw', 'de', 'Europe/Berlin'],
  ['dusseldorf', 'north rhine-westphalia|nrw', 'de', 'Europe/Berlin'],
  ['stuttgart', 'baden-wurttemberg', 'de', 'Europe/Berlin'],
  ['leipzig', 'saxony|sachsen', 'de', 'Europe/Berlin'],
  ['paris', 'ile-de-france', 'fr', 'Europe/Paris'],
  ['lyon', 'auvergne-rhone-alpes', 'fr', 'Europe/Paris'],
  ['marseille', 'provence-alpes-cote d azur', 'fr', 'Europe/Paris'],
  ['bordeaux', 'nouvelle-aquitaine', 'fr', 'Europe/Paris'],
  ['toulouse', 'occitanie', 'fr', 'Europe/Paris'],
  ['lille', 'hauts-de-france', 'fr', 'Europe/Paris'],
  ['nice', 'provence-alpes-cote d azur', 'fr', 'Europe/Paris'],
  ['amsterdam', 'north holland|noord-holland', 'nl', 'Europe/Amsterdam'],
  ['rotterdam', 'south holland|zuid-holland', 'nl', 'Europe/Amsterdam'],
  ['utrecht', 'utrecht', 'nl', 'Europe/Amsterdam'],
  ['eindhoven', 'north brabant|noord-brabant', 'nl', 'Europe/Amsterdam'],
  ['the hague', 'south holland|zuid-holland', 'nl', 'Europe/Amsterdam'],
  ['brussels', 'brussels', 'be', 'Europe/Brussels'],
  ['antwerp', 'flanders', 'be', 'Europe/Brussels'],
  ['ghent', 'flanders', 'be', 'Europe/Brussels'],
  ['zurich', 'zurich', 'ch', 'Europe/Zurich'],
  ['geneva', 'geneva', 'ch', 'Europe/Zurich'],
  ['basel', 'basel', 'ch', 'Europe/Zurich'],
  ['zug', 'zug', 'ch', 'Europe/Zurich'],
  ['bern', 'bern', 'ch', 'Europe/Zurich'],
  ['vienna', 'vienna|wien', 'at', 'Europe/Vienna'],
  ['wien', 'vienna|wien', 'at', 'Europe/Vienna'],
  ['madrid', 'community of madrid|madrid', 'es', 'Europe/Madrid'],
  ['barcelona', 'catalonia|catalunya', 'es', 'Europe/Madrid'],
  ['valencia', 'valencian community|valencia', 'es', 'Europe/Madrid'],
  ['seville', 'andalusia|andalucia', 'es', 'Europe/Madrid'],
  ['malaga', 'andalusia|andalucia', 'es', 'Europe/Madrid'],
  ['bilbao', 'basque country', 'es', 'Europe/Madrid'],
  ['lisbon', 'lisbon', 'pt', 'Europe/Lisbon'],
  ['lisboa', 'lisbon', 'pt', 'Europe/Lisbon'],
  ['porto', 'porto', 'pt', 'Europe/Lisbon'],
  ['milan', 'lombardy|lombardia', 'it', 'Europe/Rome'],
  ['milano', 'lombardy|lombardia', 'it', 'Europe/Rome'],
  ['rome', 'lazio', 'it', 'Europe/Rome'],
  ['roma', 'lazio', 'it', 'Europe/Rome'],
  ['turin', 'piedmont|piemonte', 'it', 'Europe/Rome'],
  ['florence', 'tuscany|toscana', 'it', 'Europe/Rome'],
  ['bologna', 'emilia-romagna', 'it', 'Europe/Rome'],
  ['stockholm', 'stockholm', 'se', 'Europe/Stockholm'],
  ['gothenburg', 'vastra gotaland', 'se', 'Europe/Stockholm'],
  ['malmo', 'skane', 'se', 'Europe/Stockholm'],
  ['copenhagen', 'capital region', 'dk', 'Europe/Copenhagen'],
  ['aarhus', 'central denmark', 'dk', 'Europe/Copenhagen'],
  ['oslo', 'oslo', 'no', 'Europe/Oslo'],
  ['bergen', 'vestland', 'no', 'Europe/Oslo'],
  ['helsinki', 'uusimaa', 'fi', 'Europe/Helsinki'],
  ['prague', 'prague|praha', 'cz', 'Europe/Prague'],
  ['brno', 'south moravian', 'cz', 'Europe/Prague'],
  ['budapest', 'budapest', 'hu', 'Europe/Budapest'],
  ['bucharest', 'bucharest', 'ro', 'Europe/Bucharest'],
  ['cluj-napoca', 'cluj', 'ro', 'Europe/Bucharest'],
  ['sofia', 'sofia', 'bg', 'Europe/Sofia'],
  ['athens', 'attica', 'gr', 'Europe/Athens'],
  ['tallinn', 'harju', 'ee', 'Europe/Tallinn'],
  ['riga', 'riga', 'lv', 'Europe/Riga'],
  ['vilnius', 'vilnius', 'lt', 'Europe/Vilnius'],
  ['bratislava', 'bratislava', 'sk', 'Europe/Bratislava'],
  ['ljubljana', 'ljubljana', 'si', 'Europe/Ljubljana'],
  ['zagreb', 'zagreb', 'hr', 'Europe/Zagreb'],
  ['belgrade', 'belgrade', 'rs', 'Europe/Belgrade'],
  ['kyiv', 'kyiv', 'ua', 'Europe/Kyiv'],
  ['kiev', 'kyiv', 'ua', 'Europe/Kyiv'],
  ['istanbul', 'istanbul', 'tr', 'Europe/Istanbul'],
  ['ankara', 'ankara', 'tr', 'Europe/Istanbul'],
  ['luxembourg', 'luxembourg', 'lu', 'Europe/Luxembourg'],
  // Middle East & Africa
  ['dubai', 'dubai', 'ae', 'Asia/Dubai'],
  ['abu dhabi', 'abu dhabi', 'ae', 'Asia/Dubai'],
  ['riyadh', 'riyadh', 'sa', 'Asia/Riyadh'],
  ['jeddah', 'makkah', 'sa', 'Asia/Riyadh'],
  ['doha', 'doha', 'qa', 'Asia/Qatar'],
  ['tel aviv', 'tel aviv', 'il', 'Asia/Jerusalem'],
  ['tel aviv-yafo', 'tel aviv', 'il', 'Asia/Jerusalem'],
  ['jerusalem', 'jerusalem', 'il', 'Asia/Jerusalem'],
  ['haifa', 'haifa', 'il', 'Asia/Jerusalem'],
  ['cape town', 'western cape', 'za', 'Africa/Johannesburg'],
  ['johannesburg', 'gauteng', 'za', 'Africa/Johannesburg'],
  ['cairo', 'cairo', 'eg', 'Africa/Cairo'],
  ['nairobi', 'nairobi', 'ke', 'Africa/Nairobi'],
  ['lagos', 'lagos', 'ng', 'Africa/Lagos'],
  // Asia-Pacific
  ['singapore', 'singapore', 'sg', 'Asia/Singapore'],
  ['hong kong', 'hong kong', 'hk', 'Asia/Hong_Kong'],
  ['tokyo', 'tokyo', 'jp', 'Asia/Tokyo'],
  ['osaka', 'osaka', 'jp', 'Asia/Tokyo'],
  ['seoul', 'seoul', 'kr', 'Asia/Seoul'],
  ['taipei', 'taipei', 'tw', 'Asia/Taipei'],
  ['shanghai', 'shanghai', 'cn', 'Asia/Shanghai'],
  ['beijing', 'beijing', 'cn', 'Asia/Shanghai'],
  ['shenzhen', 'guangdong', 'cn', 'Asia/Shanghai'],
  ['guangzhou', 'guangdong', 'cn', 'Asia/Shanghai'],
  ['bangalore', 'karnataka', 'in', 'Asia/Kolkata'],
  ['bengaluru', 'karnataka', 'in', 'Asia/Kolkata'],
  ['mumbai', 'maharashtra', 'in', 'Asia/Kolkata'],
  ['delhi', 'delhi', 'in', 'Asia/Kolkata'],
  ['new delhi', 'delhi', 'in', 'Asia/Kolkata'],
  ['gurgaon', 'haryana', 'in', 'Asia/Kolkata'],
  ['gurugram', 'haryana', 'in', 'Asia/Kolkata'],
  ['hyderabad', 'telangana', 'in', 'Asia/Kolkata'],
  ['pune', 'maharashtra', 'in', 'Asia/Kolkata'],
  ['chennai', 'tamil nadu', 'in', 'Asia/Kolkata'],
  ['bangkok', 'bangkok', 'th', 'Asia/Bangkok'],
  ['ho chi minh city', 'ho chi minh', 'vn', 'Asia/Ho_Chi_Minh'],
  ['hanoi', 'hanoi', 'vn', 'Asia/Ho_Chi_Minh'],
  ['kuala lumpur', 'kuala lumpur', 'my', 'Asia/Kuala_Lumpur'],
  ['manila', 'metro manila', 'ph', 'Asia/Manila'],
  ['jakarta', 'jakarta', 'id', 'Asia/Jakarta'],
  ['bali', 'bali', 'id', 'Asia/Makassar'],
  // Australia & New Zealand
  ['sydney', 'nsw|new south wales', 'au', 'Australia/Sydney'],
  ['melbourne', 'vic|victoria', 'au', 'Australia/Melbourne'],
  ['brisbane', 'qld|queensland', 'au', 'Australia/Brisbane'],
  ['gold coast', 'qld|queensland', 'au', 'Australia/Brisbane'],
  ['perth', 'wa|western australia', 'au', 'Australia/Perth'],
  ['adelaide', 'sa|south australia', 'au', 'Australia/Adelaide'],
  ['canberra', 'act|australian capital territory', 'au', 'Australia/Sydney'],
  ['auckland', 'auckland', 'nz', 'Pacific/Auckland'],
  ['wellington', 'wellington', 'nz', 'Pacific/Auckland'],
  ['christchurch', 'canterbury', 'nz', 'Pacific/Auckland'],
  // Latin America
  ['buenos aires', 'buenos aires', 'ar', 'America/Argentina/Buenos_Aires'],
  ['cordoba', 'cordoba', 'ar', 'America/Argentina/Cordoba'],
  ['sao paulo', 'sao paulo', 'br', 'America/Sao_Paulo'],
  ['rio de janeiro', 'rio de janeiro', 'br', 'America/Sao_Paulo'],
  ['belo horizonte', 'minas gerais', 'br', 'America/Sao_Paulo'],
  ['curitiba', 'parana', 'br', 'America/Sao_Paulo'],
  ['florianopolis', 'santa catarina', 'br', 'America/Sao_Paulo'],
  ['mexico city', 'cdmx|ciudad de mexico', 'mx', 'America/Mexico_City'],
  ['ciudad de mexico', 'cdmx|ciudad de mexico', 'mx', 'America/Mexico_City'],
  ['guadalajara', 'jalisco', 'mx', 'America/Mexico_City'],
  ['monterrey', 'nuevo leon', 'mx', 'America/Monterrey'],
  ['bogota', 'bogota', 'co', 'America/Bogota'],
  ['medellin', 'antioquia', 'co', 'America/Bogota'],
  ['santiago', 'santiago', 'cl', 'America/Santiago'],
  ['lima', 'lima', 'pe', 'America/Lima'],
  ['montevideo', 'montevideo', 'uy', 'America/Montevideo'],
  ['san jose', 'san jose', 'cr', 'America/Costa_Rica'],
]

const COUNTRY_CODE: Record<string, string> = {
  us: 'us', usa: 'us', 'u.s.': 'us', 'u.s.a.': 'us', 'united states': 'us', 'united states of america': 'us',
  ca: 'ca', can: 'ca', canada: 'ca',
  uk: 'gb', gb: 'gb', gbr: 'gb', 'united kingdom': 'gb', england: 'gb', scotland: 'gb', wales: 'gb', 'great britain': 'gb',
  ie: 'ie', irl: 'ie', ireland: 'ie',
  pl: 'pl', pol: 'pl', poland: 'pl', polska: 'pl',
  de: 'de', deu: 'de', germany: 'de', deutschland: 'de',
  fr: 'fr', fra: 'fr', france: 'fr',
  nl: 'nl', nld: 'nl', netherlands: 'nl', 'the netherlands': 'nl', holland: 'nl',
  be: 'be', bel: 'be', belgium: 'be',
  ch: 'ch', che: 'ch', switzerland: 'ch',
  at: 'at', aut: 'at', austria: 'at',
  es: 'es', esp: 'es', spain: 'es',
  pt: 'pt', prt: 'pt', portugal: 'pt',
  it: 'it', ita: 'it', italy: 'it', italia: 'it',
  se: 'se', swe: 'se', sweden: 'se',
  dk: 'dk', dnk: 'dk', denmark: 'dk',
  no: 'no', nor: 'no', norway: 'no',
  fi: 'fi', fin: 'fi', finland: 'fi',
  cz: 'cz', cze: 'cz', czechia: 'cz', 'czech republic': 'cz',
  hu: 'hu', hun: 'hu', hungary: 'hu',
  ro: 'ro', rou: 'ro', romania: 'ro',
  bg: 'bg', bgr: 'bg', bulgaria: 'bg',
  gr: 'gr', grc: 'gr', greece: 'gr',
  ee: 'ee', est: 'ee', estonia: 'ee',
  lv: 'lv', lva: 'lv', latvia: 'lv',
  lt: 'lt', ltu: 'lt', lithuania: 'lt',
  sk: 'sk', svk: 'sk', slovakia: 'sk',
  si: 'si', svn: 'si', slovenia: 'si',
  hr: 'hr', hrv: 'hr', croatia: 'hr',
  rs: 'rs', srb: 'rs', serbia: 'rs',
  ua: 'ua', ukr: 'ua', ukraine: 'ua',
  tr: 'tr', tur: 'tr', turkey: 'tr', turkiye: 'tr',
  lu: 'lu', lux: 'lu', luxembourg: 'lu',
  ae: 'ae', are: 'ae', uae: 'ae', 'united arab emirates': 'ae',
  sa: 'sa', sau: 'sa', 'saudi arabia': 'sa',
  qa: 'qa', qat: 'qa', qatar: 'qa',
  il: 'il', isr: 'il', israel: 'il',
  za: 'za', zaf: 'za', 'south africa': 'za',
  eg: 'eg', egy: 'eg', egypt: 'eg',
  ke: 'ke', ken: 'ke', kenya: 'ke',
  ng: 'ng', nga: 'ng', nigeria: 'ng',
  sg: 'sg', sgp: 'sg', singapore: 'sg',
  hk: 'hk', hkg: 'hk', 'hong kong': 'hk',
  jp: 'jp', jpn: 'jp', japan: 'jp',
  kr: 'kr', kor: 'kr', 'south korea': 'kr', korea: 'kr',
  tw: 'tw', twn: 'tw', taiwan: 'tw',
  cn: 'cn', chn: 'cn', china: 'cn',
  in: 'in', ind: 'in', india: 'in',
  th: 'th', tha: 'th', thailand: 'th',
  vn: 'vn', vnm: 'vn', vietnam: 'vn',
  my: 'my', mys: 'my', malaysia: 'my',
  ph: 'ph', phl: 'ph', philippines: 'ph',
  id: 'id', idn: 'id', indonesia: 'id',
  au: 'au', aus: 'au', australia: 'au',
  nz: 'nz', nzl: 'nz', 'new zealand': 'nz',
  ar: 'ar', arg: 'ar', argentina: 'ar',
  br: 'br', bra: 'br', brazil: 'br', brasil: 'br',
  mx: 'mx', mex: 'mx', mexico: 'mx',
  co: 'co', col: 'co', colombia: 'co',
  cl: 'cl', chl: 'cl', chile: 'cl',
  pe: 'pe', per: 'pe', peru: 'pe',
  uy: 'uy', ury: 'uy', uruguay: 'uy',
  cr: 'cr', cri: 'cr', 'costa rica': 'cr',
}

// Single-timezone countries only (multi-zone countries like us, ca, au, br, mx, id, ru, es, pt are excluded).
const SINGLE_TZ_COUNTRY: Record<string, string> = {
  gb: 'Europe/London', ie: 'Europe/Dublin', pl: 'Europe/Warsaw', de: 'Europe/Berlin',
  fr: 'Europe/Paris', nl: 'Europe/Amsterdam', be: 'Europe/Brussels', ch: 'Europe/Zurich',
  at: 'Europe/Vienna', it: 'Europe/Rome', se: 'Europe/Stockholm', dk: 'Europe/Copenhagen',
  no: 'Europe/Oslo', fi: 'Europe/Helsinki', cz: 'Europe/Prague', hu: 'Europe/Budapest',
  ro: 'Europe/Bucharest', bg: 'Europe/Sofia', gr: 'Europe/Athens', ee: 'Europe/Tallinn',
  lv: 'Europe/Riga', lt: 'Europe/Vilnius', sk: 'Europe/Bratislava', si: 'Europe/Ljubljana',
  hr: 'Europe/Zagreb', rs: 'Europe/Belgrade', ua: 'Europe/Kyiv', tr: 'Europe/Istanbul',
  lu: 'Europe/Luxembourg', ae: 'Asia/Dubai', sa: 'Asia/Riyadh', qa: 'Asia/Qatar',
  il: 'Asia/Jerusalem', za: 'Africa/Johannesburg', eg: 'Africa/Cairo', ke: 'Africa/Nairobi',
  ng: 'Africa/Lagos', sg: 'Asia/Singapore', hk: 'Asia/Hong_Kong', jp: 'Asia/Tokyo',
  kr: 'Asia/Seoul', tw: 'Asia/Taipei', cn: 'Asia/Shanghai', in: 'Asia/Kolkata',
  th: 'Asia/Bangkok', vn: 'Asia/Ho_Chi_Minh', my: 'Asia/Kuala_Lumpur', ph: 'Asia/Manila',
  nz: 'Pacific/Auckland', ar: 'America/Argentina/Buenos_Aires', co: 'America/Bogota',
  pe: 'America/Lima', uy: 'America/Montevideo', cr: 'America/Costa_Rica',
}

// Single-timezone US states & Canadian provinces (multi-zone states like TX, FL, TN, IN, MI, OR, ID, KS, NE, SD, ND, KY, AK are excluded).
const SINGLE_TZ_REGION: Record<string, string> = {
  california: 'America/Los_Angeles', ca_us: 'America/Los_Angeles',
  washington: 'America/Los_Angeles', wa_us: 'America/Los_Angeles',
  nevada: 'America/Los_Angeles',
  arizona: 'America/Phoenix',
  colorado: 'America/Denver', utah: 'America/Denver', 'new mexico': 'America/Denver', wyoming: 'America/Denver', montana: 'America/Denver',
  illinois: 'America/Chicago', minnesota: 'America/Chicago', wisconsin: 'America/Chicago', iowa: 'America/Chicago',
  missouri: 'America/Chicago', louisiana: 'America/Chicago', oklahoma: 'America/Chicago', arkansas: 'America/Chicago',
  alabama: 'America/Chicago', mississippi: 'America/Chicago',
  'new york': 'America/New_York', massachusetts: 'America/New_York', pennsylvania: 'America/New_York',
  'new jersey': 'America/New_York', connecticut: 'America/New_York', 'rhode island': 'America/New_York',
  vermont: 'America/New_York', 'new hampshire': 'America/New_York', maine: 'America/New_York',
  maryland: 'America/New_York', delaware: 'America/New_York', virginia: 'America/New_York',
  'west virginia': 'America/New_York', 'district of columbia': 'America/New_York',
  'north carolina': 'America/New_York', 'south carolina': 'America/New_York', georgia: 'America/New_York', ohio: 'America/New_York',
  hawaii: 'Pacific/Honolulu',
  alberta: 'America/Edmonton', 'british columbia': 'America/Vancouver',
  'new south wales': 'Australia/Sydney', victoria: 'Australia/Melbourne',
  queensland: 'Australia/Brisbane', 'western australia': 'Australia/Perth',
  'south australia': 'Australia/Adelaide',
}

const METRO_ALIASES: Record<string, string> = {
  'los angeles metropolitan area': 'los angeles, california, united states',
  'san francisco bay area': 'san francisco, california, united states',
  'greater new york city area': 'new york, new york, united states',
  'new york city metropolitan area': 'new york, new york, united states',
  'greater boston': 'boston, massachusetts, united states',
  'greater chicago area': 'chicago, illinois, united states',
  'dallas-fort worth metroplex': 'dallas, texas, united states',
  'washington dc-baltimore area': 'washington, district of columbia, united states',
  'miami-fort lauderdale area': 'miami, florida, united states',
  'greater seattle area': 'seattle, washington, united states',
  'greater philadelphia': 'philadelphia, pennsylvania, united states',
  'greater phoenix area': 'phoenix, arizona, united states',
  'greater minneapolis-st. paul area': 'minneapolis, minnesota, united states',
  'greater toronto area': 'toronto, ontario, canada',
  'greater london': 'london, england, united kingdom',
  'greater paris metropolitan region': 'paris, france',
  'greater sydney area': 'sydney, new south wales, australia',
  'greater melbourne area': 'melbourne, victoria, australia',
  'warsaw metropolitan area': 'warsaw, poland',
}

const stripAccents = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')

const normalizePart = (s: string) =>
  stripAccents(s)
    .toLowerCase()
    .replace(/^greater\s+/, '')
    .replace(/\s+(metropolitan area|metropolitan region|metro area|metroplex|bay area|area|region)$/i, '')
    .replace(/\s+/g, ' ')
    .trim()

let intlCityMapCache: Map<string, string[]> | null = null
function intlCityMap(): Map<string, string[]> {
  if (intlCityMapCache) return intlCityMapCache
  const map = new Map<string, string[]>()
  try {
    const supportedValuesOf = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf
    for (const tz of supportedValuesOf?.('timeZone') ?? []) {
      const seg = tz.split('/').pop()
      if (!seg) continue
      const key = seg.replaceAll('_', ' ').toLowerCase()
      const list = map.get(key)
      if (list) list.push(tz)
      else map.set(key, [tz])
    }
  } catch { /* Intl.supportedValuesOf unavailable */ }
  intlCityMapCache = map
  return map
}

function matchesPart(place: Place, part: string): boolean {
  const cc = COUNTRY_CODE[part]
  if (cc && place[2] === cc) return true
  return place[1].split('|').includes(part)
}

/** Only suggest a zone when all matching locations agree. */
export async function suggestTimezone(location: string | null): Promise<string | null> {
  if (!location?.trim()) return null
  const rawKey = stripAccents(location).toLowerCase().replace(/\s+/g, ' ').trim()
  const expanded = METRO_ALIASES[rawKey] ?? location
  const parts = expanded.split(',').map(normalizePart).filter(Boolean)
  if (!parts.length) return null

  // 1. Direct city match in compact table, narrowed by region/country parts.
  let found = PLACES.filter(p => p[0] === parts[0])
  if (found.length) {
    for (const part of parts.slice(1)) {
      const narrowed = found.filter(p => matchesPart(p, part))
      if (narrowed.length) found = narrowed
    }
    const zones = [...new Set(found.map(p => p[3]))]
    return zones.length === 1 ? zones[0] : null
  }

  // 2. Single-timezone region/state or country match (checks all parts from most specific to broadest).
  for (const part of parts) {
    const regionTz = SINGLE_TZ_REGION[part]
    if (regionTz) return regionTz
  }
  if (parts.length === 1) {
    const cc = COUNTRY_CODE[parts[0]]
    if (cc) return SINGLE_TZ_COUNTRY[cc] ?? null
  } else {
    // e.g. "SmallTown, Mazowieckie, Poland" -> single-timezone country still uniquely determines the zone.
    const lastCc = COUNTRY_CODE[parts[parts.length - 1]]
    if (lastCc && SINGLE_TZ_COUNTRY[lastCc]) return SINGLE_TZ_COUNTRY[lastCc]
  }

  // 3. Fallback: exact city segment in Intl.supportedValuesOf('timeZone') (only when unambiguous).
  const intlHits = intlCityMap().get(parts[0])
  if (intlHits?.length === 1) return intlHits[0]

  return null
}
