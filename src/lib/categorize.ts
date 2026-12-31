// Local, rule-based transaction categorizer. No external calls — matches a
// merchant/description against a Norwegian-merchant keyword table (and MCC as a
// secondary signal) to produce a canonical CategoryKey. Anything unmatched
// falls to 'other' so the user can correct it by hand.
//
// Pure and unit-tested. The client applies it at ingest (bank sync + backfill);
// the server never categorizes — it only preserves categories on re-sync.
import type { CategoryKey } from './categories';
import { buildMatchHaystack, foldNordic, keywordPattern, normalizeMatchText } from './text';

export interface CategorizeInput {
  merchant?: string;
  description?: string;
  mcc?: string;
  kind?: 'income' | 'expense';
}

export interface CategorizeResult {
  category: CategoryKey;
  source: 'auto';
}

// A user-defined rule: any transaction whose merchant+description contains
// `match` (case-insensitive) is forced to `category`. Rules override the
// built-in keyword/MCC engine — they're how the user teaches the app about
// merchants and account numbers it can't know generically (e.g. their loan).
export interface CategoryRule {
  id: string;
  match: string;
  category: CategoryKey;
}

// Keyword → category. A keyword matches a whole word ('rema' is not in
// "Krematoriet"); `*` at an end leaves that end open ('*apotek*' is in
// "Vitusapotek Sentrum"). A digit may follow a word directly ("REMA1000",
// "VY123"). Accents, ø and å are folded on both sides, so write 'elkjop', not
// 'elkjøp'. The first row with a hit wins, so the order is the priority:
//   1. what is also paid as a bill, so it wins over "Til:" and "Overføring";
//   2. bank fees and transfers;
//   3. card purchases. A payment to a person is never one of these, so a name
//      that is also a chain ("Til: Egon Fjeld") stays a transfer.
// A wrong category is worse than none: leave a word out when it is also a name, a
// place or an everyday word. `categorize.corpus.test.ts` measures the table.
const RULES: [CategoryKey, string[]][] = [
  // --- 1. Also paid as a bill ---
  // A place to eat may carry any name, also a chain's or a power company's.
  ['dining', [
    'restaurant', 'cafe', 'kafe', 'pizza', 'pizzeria*', 'burger', 'sushi', 'kebab', 'bistro',
    'gatekjokken', 'steakhouse',
  ]],
  // Names that hold a word of a later row: a chain's own credit card or bank, a venue
  // with a telecom sponsor, a toll company with an insurer's name, a charger with a
  // power company's.
  ['transfers', [
    'coop mastercard', 'circle k mastercard', 'shell mastercard', 'eurobonus mastercard', 'komplett bank',
    'elkjop kredittkort', 'obos-banken', 'obos banken', 'gjensidige bank',
  ]],
  ['entertainment', ['telenor arena']],
  ['transport', ['fremtind service', 'fortum charge*', 'eviny elektrifisering', 'dekkhotell*', 'leie bil', 'leie av bil', '*bilverksted*']],
  ['entertainment', ['leie ski', 'ski leie']],
  ['personalcare', ['*frisor*']],
  ['insurance', [
    '*forsikring*', 'insurance', 'seguros', 'gjensidige*', 'fremtind', 'tryg', 'frende', 'if skade*',
  ]],
  ['housing', [
    'husleie*', 'obos*', 'usbl', 'boligbygg*', 'boligutleie*', 'depositum*', 'huseier*',
    '*borettslag*', 'sameie*', '*sameiet', '*felleskostnad*',
    // Municipal fees. The bare municipality is left out: it also runs parking,
    // kindergartens and pools.
    'kommunale avg*', 'kommunale gebyr*', 'eiendomsskatt*', 'renovasjonsavgift*', 'renovasjonsgebyr*',
  ]],
  ['utilities', [
    // Power and grid. Bare 'strom' is a surname too, so it is in part 3.
    // The companies by name: '*kraft' is also in "Bemanningskraft".
    'tibber*', 'fjordkraft*', 'motkraft*', 'haugaland kraft*', 'trondheimkraft*', 'helgeland kraft*',
    'salten kraft*', 'ishavskraft*', 'nordkraft*', 'sognekraft*', 'hallingkraft*', 'tafjord kraft*',
    'istad kraft*', 'ustekveikja*', 'gudbrandsdal energi*', 'agder energi*', 'norgesenergi*',
    'sunnfjord energi*', 'valdres energi*', 'eidsiva*', '*kraftlag', '*nettleie*', 'stromregning*', 'hafslund*', 'fortum*',
    'elvia*', 'agva*', 'lyse strom', 'lyse energi*', 'lyse tele*', 'eviny*', 'bkk as', 'bkk nett*', 'tensio*', 'glitre*',
    'lnett', 'norgesnett', 'arva as', 'lede as', 'linja as',
    // Phone and broadband.
    'telenor*', 'telia*', 'onecall', 'talkmore*', 'chess mobil*', 'chess communication*', 'altibox*', 'chilimobil*', 'mycall*',
    'nextgentel*', 'globalconnect*', 'homenet', 'lycamobile*', 'phonero', 'happybytes', 'plussmobil',
    'ice communication*', 'ice norge', 'ice mobil*', 'get as', '*bredband*', 'mobilabonnement*',
  ]],
  ['subscriptions', [
    'spotify*', 'netflix*', 'hbo*', 'viaplay*', 'disney plus', 'disney+', 'disneyplus*', 'youtube*', 'google youtube*',
    'apple.com/bill', 'itunes*', 'icloud*', 'storytel*', 'audible*', 'tv 2 play', 'tv2 play', 'nrk',
    'skyshowtime*', 'discoveryplus*', 'prime video', 'amazon prime*', 'amazon music*', 'amznprime*', 'tidal', 'allente*',
    'rikstv', 'bookbeat*', 'nextory*', 'podme*', 'podimo*', 'patreon*',
    // Newspapers.
    'vg+', 'aftenposten*', 'dagbladet*', 'dagens naeringsliv', 'bergens tidende', 'adresseavisen*',
    'stavanger aftenblad', 'klassekampen', 'morgenbladet', 'nettavisen', 'schibsted*', 'amedia*',
    // Software that bills monthly.
    'adobe*', 'dropbox*', 'amazon web*', 'google workspace*', 'google cloud*', 'google one', 'google storage',
    'microsoft 365*', 'office 365', 'github*', 'openai*', 'chatgpt*', 'anthropic*', 'claude.ai*',
    'perplexity*', 'notion', 'linkedin*', 'canva', 'nordvpn*', 'duolingo*', 'strava',
    // Domains and hosting.
    'domeneshop*', 'domene*', 'webhotell*', '*hosting',
    '*abonnement',
  ]],
  // A move with a memo ("Overføring helse"). Rent and bills above keep theirs.
  ['transfers', [
    'overforing*', 'overforsel*', 'sparing', 'sparekonto*', 'aksjesparing', 'fondssparing', 'barnesparing', 'spareavtale*',
  ]],
  ['health', [
    '*apotek*', 'boots', 'farmasiet*', 'farmacia*', 'lege', 'legen', 'legene', '*legesenter*',
    '*legekontor*', '*legevakt*', 'legetime', 'fastlege*', 'barnelege*', 'hudlege*', 'oyelege*', '*tannlege*', 'tannklinikk*', 'tannhelse*',
    '*fysio*', 'kiropraktor*', 'naprapat*', 'psykolog*', '*sykehus*', 'helse', 'helsehus*',
    'helsesenter*', 'helsestasjon*', 'helsetjeneste*', 'helfo', 'aleris*', 'volvat*', 'dr dropin*',
    'dr.dropin*', 'kry', '*optiker*', 'optikk', 'specsavers*', 'synsam*', 'brilleland*', 'interoptik*',
  ]],
  ['transport', [
    'fjellinjen*', 'bompeng*', 'autopass*', 'ferde', 'skyttelpass*', 'vegfinans*', 'vegvesen*',
    'statens vegvesen', 'brobizz*', 'parkering*', '*parkering', '*parkeringshus*', '*parking*', 'easypark*',
    'apcoa*', 'aimo park*', 'onepark*', 'q-park*', 'europark*',
  ]],

  // --- 2. Bank fees and transfers ---
  ['other', ['omkostning*', '*gebyr*', 'arsavgift*', 'arspris*']],
  // NB: 'vipps' is deliberately NOT here — Vipps is a payment rail used far more
  // for buying from shops ("Vipps*Merchant") than for peer transfers, so matching
  // it wholesale mislabels ordinary purchases as transfers. Genuine peer/own-account
  // Vipps moves fall through to 'other' (or a user rule).
  ['transfers', [
    'til konto', 'egen konto', 'giro',
    // Norwegian bank feeds prefix an outgoing account/person payment with "Til:"
    // (To:) — loans, savings moves, card payments and peer transfers all use it.
    // Purchases never do, so this is a strong, generic transfer signal. Specific
    // destinations (e.g. a loan) can be reassigned with a user rule. A payment to a
    // company is the exception, see `COMPANY`.
    'til:*',
  ]],

  // --- 3. Card purchases ---
  // Two-word names that hold a grocery or fuel chain's word.
  ['shopping', ['obs bygg*', 'coop bygg*', 'extra bygg*', 'extra leker', 'best buy']],
  ['travel', ['best western*', 'hotel', 'hotell', 'hostel']],
  ['dining', ['uber eats*', 'steam kaffe*']],
  ['groceries', [
    'rema', 'kiwi', 'coop', 'meny', 'bunnpris*', 'joker', 'spar', 'eurospar*', 'interspar*',
    // Bare 'oda' is a common first name ("Vipps*Oda Moe").
    'oda.com*', 'oda norway*', 'oda as', 'kolonial.no', 'europris*', 'holdbart*', 'obs', 'matkroken*', '*dagligvar*', 'cc mat',
    'narbutikk*', 'naerbutikk*', '*frukt og gront*', 'slakter*', '*matkasse*', 'hellofresh*',
    'godtlevert*', 'too good to go*', 'toogoodto*',
    // Border-trade (Sverige/Nordby) and immigrant/specialty food shops — grocery
    // runs, just not under a chain name the table already knows.
    'ica', 'willys', 'hemkop', 'city gross', 'maximat*', 'gottebiten*', 'eurocash*', 'scanasia*',
    'international food*', 'storo internati*',
    // Generic / international grocery words and chains. 'cash and car' and other
    // stubs are there because card feeds cut the merchant at ~22 characters.
    'supermercato*', 'supermarked*', 'supermarket*', 'mercato', 'supermercado*', 'mercado', 'mercadona*',
    'grocery*', 'aldi', 'lidl', 'carrefour*', 'rimi', 'tesco*', 'sainsbury*', 'rewe', 'edeka*',
    'albert heijn*', 'cash and car*', 'pam local',
  ]],
  ['transport', [
    // Public transport and rail. 'sas' alone is also a French company form.
    'ruter*', 'vy', 'vygruppen*', 'nsb', 'entur', 'kolumbus', 'skyss', 'atb', 'brakar', 'innlandstrafikk*',
    'unibuss*', 'flytoget*', 'flybuss*', 'flixbus*', 'nor-way bussekspress', 'sj nord', 'sj norge',
    'go-ahead*', 'bane nor', 'banenor*', 'bysykkel*', 'trenitalia*', 'italo', 'atac', 'tap&go',
    'tap and go', 'metro de', 'metro roma', 'terravision*', 'titsa', 'aeroporto*',
    'sas 117*', 'sas norge', 'sas norway', 'sas scandinavian*', 'scandinavian airlines*', 'flysas*',
    'norwegian air*', 'norwegian.no', 'norwegian.com', 'wideroe*', 'ryanair*', 'wizz air*', 'wizzair*',
    'finnair*', 'klm*', 'lufthansa*', 'easyjet*', 'icelandair*', 'airline*', 'airways',
    // Ferries.
    'ferje*', '*ferje', 'fjord1*', 'torghatten*', 'norled*', 'color line*', 'fjord line*', 'hurtigruten*',
    'stena line*', 'dfds*',
    // Fuel and charging.
    'circle k', 'circlek*', 'shell', 'esso', 'uno-x', 'unox*', 'yx', 'st1', 'driv automat*',
    'tanken', 'bensin*', 'drivstoff*', 'preem', 'okq8*', 'tesla*', 'mer norway*', 'mer charging*',
    'recharge*', 'ionity*', 'kople', 'lading', 'elbillading*', 'hurtiglading*', 'ladestasjon*',
    // Taxi, scooters, rental cars and the workshop.
    'uber', 'bolt', '*taxi*', 'drosje*', 'ryde', 'voi', 'tier mobility*', 'lime ride*', 'hertz*',
    'europcar*', 'sixt*', 'avis bilutleie', 'avis budget*', 'bilutleie*', 'rent a car', 'rent-a-car',
    'car rental*', 'getaround*', 'bilkollektivet*', 'mekonomen*', 'dekk', 'togbillett*', 'dekkmann*',
    'vianor*', 'euromaster*', '*bilvask*', 'eu-kontroll*',
  ]],
  ['personalcare', [
    'barber', 'barberer*', '*barbershop*', 'hair', 'hairdresser*', 'nikita hair*', 'cutters*',
    'adam og eva', 'sayso', 'hudpleie*', '*harpleie*', 'negle*', 'massasje*', 'solarium*', 'peluqueria*',
    'rituals*',
  ]],
  ['dining', [
    '*restaurant*', 'restaurac*', 'restoran*', 'cafe*', '*cafe', 'kafe*', '*kafe', 'kaffe*', 'coffee*',
    '*coffee', 'espresso*', 'bar', '*kaffebar*', 'lunsj*', 'pub', 'burger*', '*burger', 'sushi*', '*sushi',
    'pizza*', '*pizza', 'cocktailbar*', 'saladbar*', 'vinbar*', '*bakeri*', 'baker', 'bakst', 'kantine*', 'kebab*', '*kebab', 'gjestgiveri*',
    'vertshus*', 'kro', 'kroa', 'veikro*', '*gatekjokken*', 'spiseri*', 'konditori*', '*street food*', '*streetfood*',
    'matbar*', 'smoothie*', 'juicebar*', 'kiosk*', '*kiosk', 'steak*', 'ice cream', 'iskrem*',
    // Chains.
    'mcdonald*', 'peppes*', 'dolly dimple*', 'egon', 'dominos*', 'foodora*', 'wolt*', 'just eat*',
    'deliveroo*', 'starbucks*', 'kfc', 'subway', 'los tacos*', 'jafs', 'godt brod', 'w.b. samson*',
    'joe & the juice*', 'narvesen*', '7-eleven*', 'seven eleven', 'deli de luca*', 'on the run',
    // The feed cuts "Oslo Street F(ood)".
    'street f',
    // Airport / travel-hub food operators.
    'ssp-*', 'hmshost*', 'autogrill*', 'select service*',
    // Generic international food words — a Norwegian abroad still eats out.
    'caffe*', 'gelateria*', 'gelato*', 'ristorante*', 'trattoria*', 'osteria*', 'bistro*', 'brasserie*',
    'taverna*', 'taberna*', 'tapas*', 'cuisine', 'namaste*', 'tandoori*', 'ramen*', 'chicken', 'wok',
    'noodle*', 'taipan', 'genghis khan', 'gandhi',
    // Named Oslo eating/drinking spots whose merchant string carries no other
    // signal. Safe to prune — they only ever help someone who eats there.
    'chan miyagi', 'jin yuan', 'trang foedsel', 'fotballfesten', 'brygg',
  ]],
  ['entertainment', [
    '*kino', 'kino*', 'cinema*', 'odeon', 'karaoke*', 'nordisk film*', 'sats', 'elixia*', '*fitness*',
    'evo', 'treningssenter*', 'crossfit*', 'gym', 'yoga*', '*klatresenter*', '*svommehall*', '*badeland*',
    '*bowling*', 'ticketmaster*', 'billettservice*', 'ticketco*', 'steam', 'steamgames*', 'playstation*',
    'nintendo*', 'xbox*', 'norsk tipping*', 'vinmonopol*', 'polet', 'systembolaget*',
    // Live sport, sightseeing and amusement parks.
    'ishockey*', '*stadion', '*museum*', '*museet', 'museo', 'basilica', '*teater*', 'tusenfryd*',
    'dyreparken*', 'kongeparken*', 'hunderfossen*', 'skistar*', 'skisenter*',
  ]],
  ['travel', [
    // Lodging and the trip itself. Flights, trains and transit are 'transport':
    // this is where you sleep and what you book.
    '*hotel*', '*hostel*', 'resort*', 'booking.com*', 'airbnb*', 'expedia*', 'agoda*', 'scandic*',
    'radisson*', 'citybox*', 'apartamento*', 'overnatting*', '*camping*', '*vandrerhjem*', '*turisthytte*',
    '*gjestehus*', 'palm beach', 'attractiontickets*', 'getyourguide*', 'ving norge*', 'ving reiser',
    'tui', 'apollo reiser', '*reisebyra*',
  ]],
  ['shopping', [
    // Clothes and shoes.
    'h&m', 'hm no', 'hm.com', 'zara', 'cubus', 'dressmann*', 'bik bok*', 'carlings', 'lindex*', 'kappahl*',
    'gina tricot*', 'uniqlo*', 'vero moda', 'jack & jones', 'eurosko', 'skoringen', 'zalando*', 'boozt*',
    // Electronics.
    'elkjop*', 'power', 'komplett*', 'netonnet*', 'kjell.com*', 'kjellco*', 'kjell & co*', 'elektroimport*',
    // Home, garden and building supplies.
    'ikea*', 'jysk*', 'skeidar*', 'bohus', 'bolia', 'mobelringen*', 'fagmobler*', '*mobler', 'kid',
    'princess', 'sostrene grene*', 'nille', 'normal', 'clas ohl*', 'clasohl*', 'jernia*', 'glitter',
    'festmagasinet*', 'flugger*', 'byggmax*', 'byggmakker*', 'maxbo*', 'xl-bygg*', 'xl bygg*',
    'byggern*', 'felleskjopet*', 'biltema*', 'thansen*', 'plantasjen*', 'jula', 'julanorway', '*blomster*',
    // Sport, books, toys and beauty.
    'xxl*', 'anton sport*', 'intersport*', 'outnorth*', 'sport', 'sykkel*', '*sykler', 'bicycle*', 'ark',
    'norli*', 'tanum', 'akademika*', 'adlibris*', '*bokhandel*', 'outland', 'platekompaniet*', 'lekia*',
    'vita', 'kicks', 'lyko*', 'blivakker*', 'cocopanda*',
    // Web shops, shopping centres and airport retail.
    'amazon*', 'amzn*', 'aliexpress*', 'temu*', 'shein*', 'ebay*', 'etsy*', '*netthandel*', 'nettbutikk*',
    '*kjopesenter*', 'duty free*', 'duty-free*', 'dutyfree*', 'tax free*', 'taxfree*', 'avolta*', 'dufry*',
    // Retail chains met abroad.
    'flying tiger*', 'tiger', 'mango', 'fund grube*',
    // Generic web-shop words. Not '*shop*': it is in "workshop" and "bishop".
    'shop*', '*shop.no', '*shop.com', 'webshop*', 'bikeshop*', 'webstore*', 'finn.no*',
  ]],
  // Words that say little on their own, after everything more certain.
  ['utilities', ['strom', 'ice']],
  ['transport', ['best']],
  ['groceries', ['extra', 'menu']],
  ['dining', ['mix']],
  ['housing', ['leie']],
  // How it was paid, when the text does not say for what.
  ['transfers', ['fra konto', 'nettbank', 'trustly*']],
];

// Built once: the categorizer runs over the whole ledger each time a row changes.
const RULE_PATTERNS = RULES.map(([category, keywords]) => [category, keywordPattern(keywords)] as const);

// A payee after "Til:" that ends as a company: "Til: Elkjøp Norge AS Betalt: 03.11.26".
// Only at the end of the name: "se" and "as" are also words of a message. Tested
// before ø and å are folded, or the surname Ås is one too.
const COMPANY = /(?:^|\s)til:\s*[^\s,:][^,:]*\s(?:a\/s|asa?|ab|se|nuf|ans|aps|gmbh|ltd)\s*(?:$|,|\d|betalt|melding|kid)/;

/** Whether the row pays a named company by "Til:", not a person or an own account. */
export function isCompanyPayment(input: Pick<CategorizeInput, 'merchant' | 'description'>): boolean {
  return [input.merchant, input.description].some((field) => COMPANY.test(normalizeMatchText(field)));
}

// Words some banks glue to the merchant ("VAREKJØPKIWI").
const GLUED_PREFIX = /(^|[^a-z])(varekjop|kortkjop|visakjop|visa|vipps)(?=[a-z])/g;

// Words on a bill that are also a chain: the payment reference ("KID: 0012"), an
// order number ("best.nr 4711") and a notice ("OBS!"). A number after "KID" can also
// be the shop's own, so that row gets no category.
const BILL_WORD = /(^|[^a-z])(?:kid(?=\s*[:=\d]|[.\s-]*(?:nr|nummer|\d))|best(?=[.\s-]*nr|\.)|obs(?=\s*[!:]))/g;

// ISO 18245 merchant category codes → category. The language-independent signal:
// a merchant's MCC is the same whether the card was swiped in Oslo or Rome, so
// this is what rescues a Norwegian's foreign transactions from "other". Consulted
// only when the keyword table misses. Codes we can't map confidently (e.g. lodging
// 3501–3999, cash/financial) are left out and fall through to 'other'.
const MCC_EXACT: Record<number, CategoryKey> = {
  // Groceries / food stores
  5411: 'groceries', 5422: 'groceries', 5441: 'groceries', 5451: 'groceries',
  5462: 'groceries', 5499: 'groceries',
  // Dining
  5811: 'dining', 5812: 'dining', 5813: 'dining', 5814: 'dining',
  // Transport (transit, rail, taxi, bus, fuel, tolls, parking, air carriers)
  4011: 'transport', 4111: 'transport', 4112: 'transport', 4121: 'transport',
  4131: 'transport', 4511: 'transport', 4784: 'transport', 4789: 'transport',
  5541: 'transport', 5542: 'transport', 7523: 'transport',
  // Health
  5912: 'health', 5975: 'health', 5976: 'health', 8011: 'health', 8021: 'health',
  8031: 'health', 8041: 'health', 8042: 'health', 8043: 'health', 8049: 'health',
  8050: 'health', 8062: 'health', 8071: 'health', 8099: 'health',
  // Entertainment / recreation
  5921: 'entertainment', // package/liquor store (Vinmonopolet)
  7832: 'entertainment', 7841: 'entertainment', 7911: 'entertainment',
  7922: 'entertainment', 7929: 'entertainment', 7932: 'entertainment',
  7933: 'entertainment', 7941: 'entertainment', 7991: 'entertainment',
  7992: 'entertainment', 7993: 'entertainment', 7994: 'entertainment',
  7996: 'entertainment', 7997: 'entertainment', 7998: 'entertainment',
  7999: 'entertainment',
  // Shopping / retail
  5200: 'shopping', 5211: 'shopping', 5231: 'shopping', 5251: 'shopping',
  5261: 'shopping', 5300: 'shopping', 5310: 'shopping', 5311: 'shopping',
  5331: 'shopping', 5399: 'shopping', 5722: 'shopping', 5732: 'shopping',
  5733: 'shopping', 5734: 'shopping', 5735: 'shopping', 5941: 'shopping',
  5942: 'shopping', 5943: 'shopping', 5944: 'shopping', 5945: 'shopping',
  5946: 'shopping', 5947: 'shopping', 5948: 'shopping', 5949: 'shopping',
  5950: 'shopping', 5964: 'shopping', 5970: 'shopping', 5977: 'shopping',
  5992: 'shopping', 5999: 'shopping',
  // Utilities / telecom
  4814: 'utilities', 4815: 'utilities', 4816: 'utilities', 4821: 'utilities',
  4899: 'utilities', 4900: 'utilities',
  // Digital goods → recurring subscriptions
  5815: 'subscriptions', 5816: 'subscriptions', 5817: 'subscriptions', 5818: 'subscriptions',
  // Travel: lodging, travel agencies, tourist attractions
  7011: 'travel', 4722: 'travel', 7012: 'travel', 7033: 'travel',
  // Personal care: barber/beauty shops, day spas
  7230: 'personalcare', 7297: 'personalcare', 7298: 'personalcare',
  // Insurance
  5960: 'insurance', 6300: 'insurance',
  // Housing
  6513: 'housing',
};

// A `.no` domain sitting at a word boundary, e.g. "STOVSUGERPOSER.NO" — but not
// the "no" of a sentence, and not a longer TLD-looking tail (".nordic").
const NO_DOMAIN = /[a-z0-9-]\.no(?![a-z0-9])/;

function categoryFromMcc(mcc: string): CategoryKey | undefined {
  const n = Number(mcc);
  if (!Number.isFinite(n)) return undefined;
  const exact = MCC_EXACT[n];
  if (exact) return exact;
  // Ranges: airline codes (3000–3299) and car-rental codes (3351–3500) are
  // per-carrier and stay transport; the per-chain lodging codes (3501–3999) are
  // travel. Apparel (5611–5699) and home furnishings (5711–5719) → shopping.
  if (n >= 3000 && n <= 3299) return 'transport';
  if (n >= 3351 && n <= 3500) return 'transport';
  if (n >= 3501 && n <= 3999) return 'travel';
  if (n >= 5611 && n <= 5699) return 'shopping';
  if (n >= 5711 && n <= 5719) return 'shopping';
  return undefined;
}

/**
 * Categorize with user rules taking priority over the built-in engine. Income
 * still short-circuits to `income` (rules never relabel income). Used at the
 * ingest/backfill chokepoint so a rule the user adds relabels every matching
 * row, past and future.
 */
export function categorizeWithRules(input: CategorizeInput, rules: CategoryRule[]): CategorizeResult {
  if (input.kind === 'income') return { category: 'income', source: 'auto' };
  if (rules && rules.length) {
    const hay = buildMatchHaystack(input.merchant, input.description);
    for (const r of rules) {
      const m = normalizeMatchText(r.match);
      if (m && hay.includes(m)) return { category: r.category, source: 'auto' };
    }
  }
  return categorize(input);
}

/**
 * An auto label that an older ruleset got wrong and the current one would not
 * give: `vipps` used to be a transfers keyword, so Vipps shop payments were
 * filed as transfers. Such rows are re-run through the engine; a Vipps row the
 * engine still calls a transfer (e.g. "Vipps Til: …") keeps its label.
 */
export function isStaleAutoLabel(category: string | undefined, merchant?: string, description?: string): boolean {
  return category === 'transfers' && buildMatchHaystack(merchant, description).includes('vipps');
}

/** Categorize a transaction. Income short-circuits to `income`. */
export function categorize(input: CategorizeInput): CategorizeResult {
  if (input.kind === 'income') return { category: 'income', source: 'auto' };

  const hay = buildMatchHaystack(input.merchant, input.description);
  // A payment to a company is read without its "til:", so the chain's row wins.
  const company = isCompanyPayment(input);
  let text = foldNordic(hay).replace(GLUED_PREFIX, '$1$2 ').replace(BILL_WORD, '$1');
  if (company) text = text.replace(/til:/g, ' ');
  for (const [category, pattern] of RULE_PATTERNS) {
    if (pattern.test(text)) return { category, source: 'auto' };
  }
  if (company) return { category: 'transfers', source: 'auto' };

  if (input.mcc) {
    const fromMcc = categoryFromMcc(input.mcc);
    if (fromMcc) return { category: fromMcc, source: 'auto' };
  }

  // Last resort before giving up: a merchant string that is a .no domain is a
  // Norwegian web shop ("stovsugerposer.no", "sykkelkomponenter.no"). Anything
  // with a better signal — a bank, an insurer, a utility — matched a keyword
  // above, so what reaches here is the long tail of small online retailers.
  if (NO_DOMAIN.test(hay)) return { category: 'shopping', source: 'auto' };

  return { category: 'other', source: 'auto' };
}

export interface RecategorizeRow extends CategorizeInput {
  id: string;
  category?: string;
  categorySource?: 'auto' | 'manual';
}

export interface RecategorizeChange {
  id: string;
  from: string | undefined;
  to: CategoryKey;
}

/**
 * Preview of re-running `categorizeWithRules` over the auto-labelled rows. Only
 * rows with `categorySource === 'auto'` are considered, so a manual label (or a
 * row with no recorded source) never changes. Lists just the rows whose category
 * would actually change.
 */
export function recategorizeAuto(transactions: RecategorizeRow[], rules: CategoryRule[]): { changes: RecategorizeChange[] } {
  const changes: RecategorizeChange[] = [];
  for (const t of transactions) {
    if (t.categorySource !== 'auto') continue;
    const { category } = categorizeWithRules({ merchant: t.merchant, description: t.description, mcc: t.mcc, kind: t.kind }, rules);
    if (category !== t.category) changes.push({ id: t.id, from: t.category, to: category });
  }
  return { changes };
}

/** A stored row as the ingest categorizer reads and writes it. */
export interface CategorizableRow extends CategorizeInput {
  category?: string;
  categorySource?: 'auto' | 'manual';
}

/**
 * The categories the app gives at its ingest chokepoint (bank-synced rows,
 * imports, legacy backfill). Two cases are (re)labelled by the deterministic
 * rule engine: rows with no category, and auto-labelled 'other' rows (so when
 * the ruleset improves the existing "Annet" pile upgrades itself). A user rule
 * wins over any auto label, so adding or removing a rule re-labels matching
 * rows. Manual labels and already-confident auto labels are never touched,
 * except ones an older ruleset got wrong (`isStaleAutoLabel`). Returns `rows`
 * itself when nothing changes, so a re-run stops.
 */
export function autoCategorizeRows<T extends CategorizableRow>(rows: T[], rules: CategoryRule[]): T[] {
  let changed = false;
  const next = rows.map((t) => {
    if (t.categorySource === 'manual') return t;         // respect user edits
    const ruleHit = categorizeWithRules({ merchant: t.merchant, description: t.description, mcc: t.mcc, kind: t.kind }, rules);
    const matchedByRule = rules.some((r) => {
      const m = normalizeMatchText(r.match);
      return !!m && buildMatchHaystack(t.merchant, t.description).includes(m);
    });
    if (!matchedByRule && t.category && t.category !== 'other' && !isStaleAutoLabel(t.category, t.merchant, t.description)) return t;
    if (ruleHit.category === t.category) return t;
    changed = true;
    return { ...t, category: ruleHit.category, categorySource: ruleHit.source };
  });
  return changed ? next : rows;
}
