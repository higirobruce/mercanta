export type Lang = "en" | "rw" | "fr";
type Dict = Record<string, string>;
// Every user-visible string goes through t() (FRD M01-R06). Kinyarwanda/French strings are first drafts for review by a native speaker.
const dict: Record<Lang, Dict> = {
  en: {
    scan: "Scan barcode or type SKU", add: "Add", total: "TOTAL", tendered: "Cash received", payCash: "Pay cash", change: "Change", newSale: "New sale",
    empty: "Scan an item to start", online: "Online", offline: "Offline", pending: "Pending sync", opWindow: "Operational window", fiscalWindow: "Fiscal window",
    blocked: "Sales are blocked", unknown: "Unknown item", receipt: "Receipt", printed: "Receipt printed", notPrinted: "Printer unavailable - sale saved, reprint from list",
    recent: "Recent sales", fiscalOk: "Fiscal", fiscalPending: "not fiscal yet", reprint: "Reprint", syncNow: "Sync now", remaining: "left", qty: "Qty", remove: "Remove", exact: "Exact", notFiscal: "Not a fiscal receipt yet (fiscal submission pending)",
    refund: "Refund", refundTitle: "Refund items", refundDone: "Refund recorded", refundTotal: "Refund total", sale: "Sale", close: "Close", doRefund: "Refund selected", sold: "sold", left: "refundable",
    INSUFFICIENT_STOCK: "Not enough stock", OFFLINE_STOCK_LIMIT: "Not enough stock for offline selling (this till's share is used up)", available: "available",
    OPERATIONAL_WINDOW_EXPIRED: "Operational window expired. Connect to the store server to sync before selling.",
    FISCAL_WINDOW_EXPIRED: "Fiscal window (24 h) expired. Normal sales are blocked until the till reconnects.",
  },
  rw: {
    scan: "Sikana barikodi cyangwa andika SKU", add: "Ongeraho", total: "AMAFARANGA YOSE", tendered: "Amafaranga yakiriwe", payCash: "Ishyura mu ntoki", change: "Ibiguzi bisigaye", newSale: "Igurisha rishya",
    empty: "Sikana igicuruzwa utangire", online: "Ihujwe", offline: "Ntihujwe", pending: "Bitegereje guhuzwa", opWindow: "Igihe cyo gukora nta murongo", fiscalWindow: "Igihe cya fiscal",
    blocked: "Igurisha ryarahagaritswe", unknown: "Igicuruzwa kitazwi", receipt: "Inyemezabwishyu", printed: "Inyemezabwishyu yacapwe", notPrinted: "Printer ntiboneka - igurisha ryabitswe",
    recent: "Ibyaguzwe vuba", fiscalOk: "Fiscal", fiscalPending: "ntiraba fiscal", reprint: "Ongera ucape", syncNow: "Huza ubu", remaining: "busigaye", qty: "Ingano", remove: "Kuraho", exact: "Nyayo", notFiscal: "Ntiragera kuri fiscal",
    refund: "Subiza amafaranga", refundTitle: "Subiza ibicuruzwa", refundDone: "Isubizwa ryabitswe", refundTotal: "Amafaranga yose yasubijwe", sale: "Igurisha", close: "Funga", doRefund: "Subiza ibyatoranyijwe", sold: "byaguzwe", left: "bisigaye gusubizwa",
    INSUFFICIENT_STOCK: "Nta bicuruzwa bihagije", OFFLINE_STOCK_LIMIT: "Nta bicuruzwa bihagije byo kugurisha nta murongo", available: "bihari",
    OPERATIONAL_WINDOW_EXPIRED: "Igihe cyarangiye. Huza na seriveri mbere yo kugurisha.",
    FISCAL_WINDOW_EXPIRED: "Igihe cya fiscal (amasaha 24) cyarangiye. Igurisha ryarahagaritswe kugeza uhuje.",
  },
  fr: {
    scan: "Scanner le code-barres ou saisir le SKU", add: "Ajouter", total: "TOTAL", tendered: "Espèces reçues", payCash: "Payer en espèces", change: "Monnaie", newSale: "Nouvelle vente",
    empty: "Scannez un article pour commencer", online: "En ligne", offline: "Hors ligne", pending: "En attente de synchro", opWindow: "Fenêtre opérationnelle", fiscalWindow: "Fenêtre fiscale",
    blocked: "Ventes bloquées", unknown: "Article inconnu", receipt: "Reçu", printed: "Reçu imprimé", notPrinted: "Imprimante indisponible - vente enregistrée, réimprimer depuis la liste",
    recent: "Ventes récentes", fiscalOk: "Fiscal", fiscalPending: "pas encore fiscal", reprint: "Réimprimer", syncNow: "Synchroniser", remaining: "restant", qty: "Qté", remove: "Retirer", exact: "Exact", notFiscal: "Pas encore un reçu fiscal (soumission en attente)",
    refund: "Rembourser", refundTitle: "Rembourser des articles", refundDone: "Remboursement enregistré", refundTotal: "Total remboursé", sale: "Vente", close: "Fermer", doRefund: "Rembourser la sélection", sold: "vendu", left: "remboursable",
    INSUFFICIENT_STOCK: "Stock insuffisant", OFFLINE_STOCK_LIMIT: "Stock insuffisant pour la vente hors ligne (la part de cette caisse est épuisée)", available: "disponible",
    OPERATIONAL_WINDOW_EXPIRED: "Fenêtre opérationnelle expirée. Connectez-vous au serveur avant de vendre.",
    FISCAL_WINDOW_EXPIRED: "Fenêtre fiscale (24 h) expirée. Ventes bloquées jusqu'à la reconnexion.",
  },
};
export const t = (lang: Lang, key: string) => dict[lang][key] ?? dict.en[key] ?? key;
