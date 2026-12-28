/** Petits textes communs aux deux comptes. */
/** Nombre à la française : « −3 591,60 ». Espace insécable ordinaire : la fenêtre noire de Windows sait l'afficher. */
export function num(x: number, digits = 2) {
  const [whole = "", part] = Math.abs(x).toFixed(digits).split(".");
  return `${Number(x.toFixed(digits)) < 0 ? "−" : ""}${whole.replace(/\B(?=(\d{3})+$)/g, "\u00a0")}${part ? `,${part}` : ""}`;
}
/** Comme `num`, avec « + » devant un gain. */
const signed = (x: number, digits: number) => `${Number(x.toFixed(digits)) > 0 ? "+" : ""}${num(x, digits)}`;
export const eur = (x: number) => `${signed(x, 2)} €`;
/** « +3,4 fois » : résultat d'un trade par rapport à sa mise. */
export const times = (r: number) => `${signed(r, 1)} fois`;
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);
