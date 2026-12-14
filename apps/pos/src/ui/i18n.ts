export type Lang = "en" | "rw" | "fr";
type Dict = Record<string, string>;
// Every user-visible string goes through t() (FRD M01-R06). Kinyarwanda/French strings are first drafts for review by a native speaker.
const dict: Record<Lang, Dict> = {
  en: {
    PAYMENT_OFFLINE: "Offline: cash only. Mobile money and card need the store server.", amount: "Amount", phone: "Phone number", sendRequest: "Send request", cancel: "Cancel", dismiss: "Dismiss", balanceDue: "Balance due",
    pay_initiated: "Sending...", pay_pending: "Waiting for customer", pay_captured: "Paid", pay_failed: "Declined", pay_cancelled: "Cancelled", pay_pending_reconcile: "NOT CONFIRMED", pay_unknown_hint: "Not paid. Do not release goods. A supervisor will reconcile this payment.",
    scan: "Scan barcode or type SKU", add: "Add", total: "TOTAL", tendered: "Cash received", payCash: "Pay cash", change: "Change", newSale: "New sale",
    empty: "Scan an item to start", online: "Online", offline: "Offline", pending: "Pending sync", opWindow: "Operational window", fiscalWindow: "Fiscal window",
    blocked: "Sales are blocked", unknown: "Unknown item", receipt: "Receipt", printed: "Receipt printed", notPrinted: "Printer unavailable - sale saved, reprint from list",
    recent: "Recent sales", loginTitle: "Cashier login", user: "User", pin: "PIN", loginBtn: "Log in", logoutBtn: "Log out", openSessionTitle: "Open till session", openingFloat: "Opening float (RWF)", openSessionBtn: "Open session", closeSessionBtn: "Close session", counted: "Counted cash (RWF)", expectedCash: "Expected cash", variance: "Variance", approver: "Approver", approverPin: "Approver PIN", NO_CREDENTIALS: "Connect to the store server once to enable logins", CREDENTIALS_STALE: "Credentials expired: connect to refresh", BAD_PIN: "Wrong PIN", LOCKED: "Locked: too many wrong PINs", fiscalOk: "Fiscal", fiscalPending: "not fiscal yet", reprint: "Reprint", syncNow: "Sync now", remaining: "left", qty: "Qty", remove: "Remove", exact: "Exact", notFiscal: "Not a fiscal receipt yet (fiscal submission pending)",
    refund: "Refund", refundTitle: "Refund items", refundDone: "Refund recorded", refundTotal: "Refund total", sale: "Sale", close: "Close", doRefund: "Refund selected", sold: "sold", left: "refundable",
    INSUFFICIENT_STOCK: "Not enough stock", OFFLINE_STOCK_LIMIT: "Not enough stock for offline selling (this till's share is used up)", available: "available",
    OPERATIONAL_WINDOW_EXPIRED: "Operational window expired. Connect to the store server to sync before selling.",
    FISCAL_WINDOW_EXPIRED: "Fiscal window (24 h) expired. Normal sales are blocked until the till reconnects.",
  },
  rw: {
    PAYMENT_OFFLINE: "Nta murongo: amafaranga mu ntoki gusa. MoMo na karita bikenera seriveri.", amount: "Amafaranga", phone: "Numero ya telefone", sendRequest: "Ohereza ubusabe", cancel: "Hagarika", dismiss: "Ihisha", balanceDue: "Asigaye",
    pay_initiated: "Biraboherezwa...", pay_pending: "Dutegereje umukiriya", pay_captured: "Yishyuwe", pay_failed: "Byanze", pay_cancelled: "Byahagaritswe", pay_pending_reconcile: "NTIBYEMEJWE", pay_unknown_hint: "Ntiyishyuwe. Ntugatange ibicuruzwa. Umugenzuzi azabisuzuma.",
    scan: "Sikana barikodi cyangwa andika SKU", add: "Ongeraho", total: "AMAFARANGA YOSE", tendered: "Amafaranga yakiriwe", payCash: "Ishyura mu ntoki", change: "Ibiguzi bisigaye", newSale: "Igurisha rishya",
    empty: "Sikana igicuruzwa utangire", online: "Ihujwe", offline: "Ntihujwe", pending: "Bitegereje guhuzwa", opWindow: "Igihe cyo gukora nta murongo", fiscalWindow: "Igihe cya fiscal",
    blocked: "Igurisha ryarahagaritswe", unknown: "Igicuruzwa kitazwi", receipt: "Inyemezabwishyu", printed: "Inyemezabwishyu yacapwe", notPrinted: "Printer ntiboneka - igurisha ryabitswe",
    recent: "Ibyaguzwe vuba", loginTitle: "Kwinjira k'umucuruzi", user: "Umukoresha", pin: "PIN", loginBtn: "Injira", logoutBtn: "Sohoka", openSessionTitle: "Fungura igihe cy'akazi", openingFloat: "Amafaranga atangira (RWF)", openSessionBtn: "Fungura", closeSessionBtn: "Funga igihe cy'akazi", counted: "Amafaranga abaruwe (RWF)", expectedCash: "Ayari ategerejwe", variance: "Itandukaniro", approver: "Uwemeza", approverPin: "PIN y'uwemeza", NO_CREDENTIALS: "Huza seriveri rimwe kugira ngo winjire", CREDENTIALS_STALE: "Ibyangombwa byarengeje igihe: huza", BAD_PIN: "PIN siyo", LOCKED: "Birafunze: PIN zitari zo nyinshi", fiscalOk: "Fiscal", fiscalPending: "ntiraba fiscal", reprint: "Ongera ucape", syncNow: "Huza ubu", remaining: "busigaye", qty: "Ingano", remove: "Kuraho", exact: "Nyayo", notFiscal: "Ntiragera kuri fiscal",
    refund: "Subiza amafaranga", refundTitle: "Subiza ibicuruzwa", refundDone: "Isubizwa ryabitswe", refundTotal: "Amafaranga yose yasubijwe", sale: "Igurisha", close: "Funga", doRefund: "Subiza ibyatoranyijwe", sold: "byaguzwe", left: "bisigaye gusubizwa",
    INSUFFICIENT_STOCK: "Nta bicuruzwa bihagije", OFFLINE_STOCK_LIMIT: "Nta bicuruzwa bihagije byo kugurisha nta murongo", available: "bihari",
    OPERATIONAL_WINDOW_EXPIRED: "Igihe cyarangiye. Huza na seriveri mbere yo kugurisha.",
    FISCAL_WINDOW_EXPIRED: "Igihe cya fiscal (amasaha 24) cyarangiye. Igurisha ryarahagaritswe kugeza uhuje.",
  },
  fr: {
    PAYMENT_OFFLINE: "Hors ligne : espèces uniquement. Mobile money et carte nécessitent le serveur du magasin.", amount: "Montant", phone: "Numéro de téléphone", sendRequest: "Envoyer la demande", cancel: "Annuler", dismiss: "Fermer", balanceDue: "Reste à payer",
    pay_initiated: "Envoi...", pay_pending: "En attente du client", pay_captured: "Payé", pay_failed: "Refusé", pay_cancelled: "Annulé", pay_pending_reconcile: "NON CONFIRMÉ", pay_unknown_hint: "Non payé. Ne remettez pas la marchandise. Un superviseur rapprochera ce paiement.",
    scan: "Scanner le code-barres ou saisir le SKU", add: "Ajouter", total: "TOTAL", tendered: "Espèces reçues", payCash: "Payer en espèces", change: "Monnaie", newSale: "Nouvelle vente",
    empty: "Scannez un article pour commencer", online: "En ligne", offline: "Hors ligne", pending: "En attente de synchro", opWindow: "Fenêtre opérationnelle", fiscalWindow: "Fenêtre fiscale",
    blocked: "Ventes bloquées", unknown: "Article inconnu", receipt: "Reçu", printed: "Reçu imprimé", notPrinted: "Imprimante indisponible - vente enregistrée, réimprimer depuis la liste",
    recent: "Ventes récentes", loginTitle: "Connexion caissier", user: "Utilisateur", pin: "PIN", loginBtn: "Connexion", logoutBtn: "Déconnexion", openSessionTitle: "Ouvrir la session de caisse", openingFloat: "Fond de caisse (RWF)", openSessionBtn: "Ouvrir", closeSessionBtn: "Clôturer la session", counted: "Espèces comptées (RWF)", expectedCash: "Espèces attendues", variance: "Écart", approver: "Approbateur", approverPin: "PIN approbateur", NO_CREDENTIALS: "Connectez-vous une fois au serveur pour activer les connexions", CREDENTIALS_STALE: "Identifiants expirés : reconnectez-vous", BAD_PIN: "PIN incorrect", LOCKED: "Verrouillé : trop de PIN erronés", fiscalOk: "Fiscal", fiscalPending: "pas encore fiscal", reprint: "Réimprimer", syncNow: "Synchroniser", remaining: "restant", qty: "Qté", remove: "Retirer", exact: "Exact", notFiscal: "Pas encore un reçu fiscal (soumission en attente)",
    refund: "Rembourser", refundTitle: "Rembourser des articles", refundDone: "Remboursement enregistré", refundTotal: "Total remboursé", sale: "Vente", close: "Fermer", doRefund: "Rembourser la sélection", sold: "vendu", left: "remboursable",
    INSUFFICIENT_STOCK: "Stock insuffisant", OFFLINE_STOCK_LIMIT: "Stock insuffisant pour la vente hors ligne (la part de cette caisse est épuisée)", available: "disponible",
    OPERATIONAL_WINDOW_EXPIRED: "Fenêtre opérationnelle expirée. Connectez-vous au serveur avant de vendre.",
    FISCAL_WINDOW_EXPIRED: "Fenêtre fiscale (24 h) expirée. Ventes bloquées jusqu'à la reconnexion.",
  },
};
export const t = (lang: Lang, key: string) => dict[lang][key] ?? dict.en[key] ?? key;
