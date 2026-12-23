/**
 * Wallets proposés sur la page Robinhood, choisis le 23/12/2026 sur 30 jours de trades de 46 memecoins de Robinhood Chain :
 * gagnants au début et à la fin de la période, sur au moins 4 tokens. Un bon passé ne dit pas que la copie gagne :
 * sur les 10 derniers jours, copier ce type de wallets perdait environ 2 % par achat, frais compris.
 */
export const SUGGESTED: Record<string, { address: string; label: string }[]> = {
  robinhood: [
    { address: "0x4b144b9db61d2ba457066be711eb5a87f04f7e26", label: "Top 1" },
    { address: "0x967898b3fa4214e3ce504476e4ea6dbc52b9df5a", label: "Top 2" },
    { address: "0xc6edd081809954047c8850d878aa18b4f2344f49", label: "Top 3" },
    { address: "0x020f68ca79fbb2a8263abc0e537790d2b829571c", label: "Top 4" },
    { address: "0xeaa850e85c99f09c19111cf4b227a48748882274", label: "Top 5" },
    { address: "0x8b73c11e053581620bf5d7826d0942c50cb7b9cf", label: "Top 6" },
    { address: "0x7ec85c45b7a468f34cdfbd5e111bfc7379ed4309", label: "Top 7" },
    { address: "0x1111110f0f73c0b2ef09ec012eae758b3e03a902", label: "Top 8" },
    { address: "0x27c8f684998f161f0a1a61bc7883231187973e9b", label: "Top 9" },
    { address: "0x3f144bd0b681bda4c9ff68537c28d878c37b13fe", label: "Top 10" },
    { address: "0xdf15d2ae58df24b469903da3fae214f8ce5b1f71", label: "Top 11" },
    { address: "0x73a498ca0a8a671e79f6c27587239972143357c4", label: "Top 12" },
    { address: "0x3ee334f1cb822f27e168bd1f59f11c35d1f1a43f", label: "Top 13" },
    { address: "0x1bf2629e849bfc605affcbe775632da579cf1339", label: "Top 14" },
    { address: "0xe5cf788037293e458db9e2f38141446cf6e9801e", label: "Top 15" },
    { address: "0xff4b22735b005beaeb564ab74bd37286597f10c9", label: "Top 16" },
    { address: "0x8806f675c64d2157bc567a5b9b33f98aae9016f1", label: "Top 17" },
    { address: "0xa27a095a9825d7a18cfc68c69792b01b55b724e6", label: "Top 18" },
    { address: "0x7760ebe350ce97797c0b9a49d24059082c28b7b0", label: "Top 19" },
    { address: "0xde78a646c581f4b253ab49859590fcd427db2aab", label: "Top 20" },
  ],
};
