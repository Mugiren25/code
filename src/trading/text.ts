/** Petits textes communs aux deux comptes. */
export const eur = (x: number) => `${x < 0 ? "−" : "+"}${Math.abs(x).toFixed(2)} €`;
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);
