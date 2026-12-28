/** Pays reconnus dans un titre d'actualité en français. */
export interface Country { code: string; name: string }
const names = new Intl.DisplayNames(["fr"], { type: "region" });
export const countryName = (code: string) => { try { return names.of(code) ?? code; } catch { return code; } };

/** Mots qui désignent un pays, en plus de son nom. Les racines finissent par « * ». Le sens économique d'abord : « Fed » et « Wall Street » parlent des États-Unis. */
const WORDS: Record<string, string> = {
  EU: "zone euro commission europeenne bce ue europeen*",
  US: "etats-unis usa americain* washington maison blanche pentagone trump fed wall street new york californie texas floride", CN: "chinois* pekin shanghai xi jinping", RU: "russe* moscou kremlin poutine", UA: "ukrainien* kiev kyiv zelensky",
  FR: "francais* paris elysee matignon macron", DE: "allemand* berlin bundesbank", GB: "britannique* londres royaume-uni angleterre ecosse downing street", IT: "italien* rome", ES: "espagnol* madrid catalogne barcelone", PT: "portugais* lisbonne",
  CH: "suisse* geneve zurich bns", BE: "belge* bruxelles", NL: "neerlandais* pays-bas la haye amsterdam", IE: "irlandais* dublin", GR: "grec grecs grecque* athenes", TR: "turc turcs turque* ankara istanbul erdogan", PL: "polonais* varsovie", HU: "hongrois* budapest", RO: "roumain* bucarest",
  SE: "suedois* stockholm", NO: "norvegien* oslo", FI: "finlandais* helsinki", DK: "danois* copenhague", GL: "groenlandais*", RS: "serbe* belgrade", BY: "bielorusse* minsk", CZ: "tcheque* prague", AT: "autrichien*",
  IL: "israelien* tel-aviv tel aviv netanyahou netanyahu tsahal", PS: "palestinien* gaza cisjordanie hamas", IR: "iranien* teheran", IQ: "irakien* bagdad", SY: "syrien* damas", LB: "libanais* beyrouth hezbollah", SA: "saoudien* riyad", AE: "emirati* dubai abou dhabi emirats", QA: "qatari* doha", YE: "yemenite* houthi*", KW: "koweitien*", JO: "jordanien* amman",
  JP: "japonais* tokyo nikkei", KR: "sud-coreen* coree du sud seoul", KP: "nord-coreen* coree du nord pyongyang kim jong*", TW: "taiwanais* taipei tsmc", IN: "indien indiens indienne* new delhi bombay mumbai modi", PK: "pakistanais* islamabad", BD: "bangladais* dacca", AF: "afghan* kaboul taliban*", ID: "indonesien* jakarta", PH: "philippin* manille", VN: "vietnamien* hanoi", TH: "thailandais* bangkok", MM: "birman* birmanie", MY: "malaisien* kuala lumpur", KH: "cambodgien*", AU: "australien* sydney canberra", NZ: "neo-zelandais*",
  CA: "canadien* ottawa toronto quebec quebecois*", MX: "mexicain* mexico", BR: "bresilien* brasilia sao paulo rio de janeiro lula", AR: "argentin argentins argentine* buenos aires milei", VE: "venezuelien* caracas maduro", CO: "colombien* bogota", CL: "chilien* santiago", PE: "peruvien* lima", CU: "cubain* la havane", HT: "haitien* port-au-prince", EC: "equatorien* quito", BO: "bolivien*",
  EG: "egyptien* le caire", MA: "marocain* rabat casablanca", DZ: "algerien* alger", TN: "tunisien* tunis", LY: "libyen* tripoli", SD: "soudanais* khartoum darfour", SS: "sud-soudanais*", ET: "ethiopien* addis-abeba", NG: "nigerian* abuja lagos boko haram", ZA: "sud-africain* pretoria johannesburg", CD: "rdc congolais* kinshasa", ML: "malien* bamako", NE: "nigerien* niamey", BF: "burkinabe* ouagadougou", SN: "senegalais* dakar", CI: "ivoirien* abidjan", CM: "camerounais* yaounde", KE: "kenyan* nairobi", SO: "somalien* mogadiscio", TD: "tchadien* n'djamena", GA: "gabonais*", MG: "malgache*", RW: "rwandais* kigali",
  KZ: "kazakh*", GE: "georgien* tbilissi", AM: "armenien* erevan", AZ: "azerbaidjanais* bakou", MD: "moldave* chisinau", UZ: "ouzbek*",
};
/** Noms qui veulent dire autre chose dans un titre, ou contenus dans un autre pays. */
const PLAIN: Record<string, string> = { CD: "republique democratique du congo", CG: "congo-brazzaville", KP: "", KR: "", GE: "georgie", NE: "au niger", ML: "mali", GN: "la guinee", IN: "l'inde en inde", US: "", TD: "tchad", OM: "sultanat d'oman", PS: "palestine", CZ: "republique tcheque tchequie", MM: "myanmar" };

const flat = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[’']/g, "'").replace(/[«»"“”:;,.!?()]/g, " ").replace(/\s+/g, " ");
/** Expressions de plusieurs mots écrites d'un bloc dans WORDS. */
const PHRASES = ["zone euro", "commission europeenne", "maison blanche", "wall street", "new york", "xi jinping", "downing street", "la haye", "tel aviv", "abou dhabi", "coree du sud", "coree du nord", "new delhi", "kuala lumpur", "sao paulo", "rio de janeiro", "buenos aires", "la havane", "le caire", "boko haram", "republique democratique du congo", "au niger", "la guinee", "l'inde", "en inde", "sultanat d'oman", "republique tcheque", "kim jong*"];
const parts = (s: string) => { let left = ` ${s} `; const out: string[] = []; for (const p of PHRASES) if (left.includes(` ${p} `)) { out.push(p); left = left.replace(` ${p} `, " "); } return [...out, ...left.trim().split(" ").filter(Boolean)]; };
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pattern = (words: string[]) => new RegExp(`(?<![a-z-])(?:${words.map((w) => w.endsWith("*") ? `${escape(w.slice(0, -1))}[a-z]*` : escape(w)).join("|")})(?![a-z-])`);

const FINDERS = new Map<string, RegExp>();
/** `codes` = pays dessinés sur la carte. */
export function finders(codes: string[]) {
  for (const code of codes) if (!FINDERS.has(code)) {
    const own = PLAIN[code] ?? flat(countryName(code)), words = [...parts(WORDS[code] ?? ""), ...(PLAIN[code] === undefined ? [own] : parts(own))].filter(Boolean);
    if (words.length) FINDERS.set(code, pattern(words));
  }
  return FINDERS;
}
/** Expressions où le nom d'un pays ne parle pas du pays. */
const FALSE = /montagnes? russes?|poupees? russes?|roulette russe|washington post|new york times|filet americain|france (?:[2-5]|tv|televisions|inter|info|bleu|culture|musique)(?![a-z0-9])|radio france|tour de france/g;
/** Pays cités dans un titre, sans doublon. */
export function citedIn(title: string, codes: string[]): string[] {
  const text = ` ${flat(title).replace(FALSE, " ")} `, all = finders(codes);
  return codes.filter((c) => all.get(c)?.test(text));
}
