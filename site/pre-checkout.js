// Antes de abrir o pagamento da Hotmart ou da Eduzz, pede nome e WhatsApp. Vale para
// todo link de pagamento das duas no site, inclusive nas páginas em HTML puro.
// Regra principal: nada daqui pode impedir a compra. Se algo falhar, o
// pagamento abre como abria antes.
(function () {
  "use strict";
  if (window.preCheckout) return;

  // <script src="/pre-checkout.js" defer data-endpoint="https://PROJETO.supabase.co/functions/v1/pre-checkout" data-privacy="/privacidade"></script>
  var config = document.currentScript ? document.currentScript.dataset : {};
  var ENDPOINT = config.endpoint;
  var PRIVACY = config.privacy || "/";
  if (!ENDPOINT) return;
  var SAVED = "pre_checkout";
  var releasing = null; // link liberado para seguir até a Hotmart
  var person = null;
  var host, dialog, form, nameInput, phoneInput, nameError, phoneError, trap, link;

  var digits = function (value) { return String(value || "").replace(/\D/g, ""); };

  // Celular brasileiro com DDD. Aceita colar com +55 e zero na frente.
  function parsePhone(value) {
    var d = digits(value).replace(/^0+/, "");
    if (d.length >= 12 && d.indexOf("55") === 0) d = d.slice(2);
    return /^[1-9][1-9]9\d{8}$/.test(d) && !/^\d\d(\d)\1{8}$/.test(d) ? d : null;
  }
  // O 55 na frente é o do Brasil só quando o resto não fecha com um celular do
  // DDD 55 (RS): dígito a mais digitado por engano não pode trocar o número.
  function maskPhone(value) {
    var d = digits(value).replace(/^0+/, "");
    if (d.length >= 13 || (d.length === 12 && d.charAt(2) !== "9")) d = d.replace(/^55/, "");
    d = d.slice(0, 11);
    if (d.length < 3) return d;
    return "(" + d.slice(0, 2) + ") " + d.slice(2, 7) + (d.length > 7 ? "-" + d.slice(7) : "");
  }
  function parseName(value) {
    var n = String(value || "").replace(/\s+/g, " ").trim().slice(0, 80);
    return /\p{L}{2,}/u.test(n) && !/[<>{}@]|https?:/i.test(n) ? n : null;
  }

  // Código sem dado pessoal. Vai no link e volta no aviso da compra, então a venda
  // é reconhecida mesmo que a pessoa pague com outro telefone.
  function newCode() {
    var b = crypto.getRandomValues(new Uint8Array(6));
    return "pc-" + Array.prototype.map.call(b, function (n) { return ("0" + n.toString(16)).slice(-2); }).join("");
  }

  function isEduzz(url) { return /\.eduzz\.com$/.test(url.hostname); }
  function checkoutLink(target) {
    var a = target instanceof Element ? target.closest("a[href]") : null;
    if (!a) return null;
    try { return /^(pay\.hotmart|(chk|sun)\.eduzz)\.com$/.test(new URL(a.href).hostname) ? a : null; } catch (_) { return null; }
  }

  function remember(value) {
    person = value;
    try { sessionStorage.setItem(SAVED, JSON.stringify(value)); } catch (_) { /* sem armazenamento, pergunta de novo */ }
  }
  function recall() {
    if (person) return person;
    try {
      var saved = JSON.parse(sessionStorage.getItem(SAVED) || "null");
      if (saved && parseName(saved.name) && parsePhone(saved.phone)) person = { name: saved.name, phone: saved.phone, code: /^pc-[0-9a-f]{12}$/.test(saved.code) ? saved.code : newCode() };
    } catch (_) { /* dado inválido é como não ter dado */ }
    return person;
  }

  function notify(who, href) {
    try {
      var url = new URL(href);
      // text/plain evita a consulta prévia do navegador e o envio termina mesmo se a aba mudar.
      fetch(ENDPOINT, {
        method: "POST", keepalive: true, credentials: "omit", headers: { "Content-Type": "text/plain" },
        body: JSON.stringify({ name: who.name, phone: who.phone, code: who.code, site: trap ? trap.value : "",
          checkout: url.origin + url.pathname + (url.searchParams.get("off") ? "?off=" + url.searchParams.get("off") : ""),
          page: location.pathname }),
      }).catch(function () {});
    } catch (_) { /* a compra segue */ }
  }

  // O clique segue pelo próprio link, para a medição e a origem do anúncio
  // continuarem como são hoje. Nome e telefone só entram no endereço aberto, nunca
  // no link, porque o Tag Manager lê o link. Com cookies aceitos é ele que abre o
  // pagamento, e a pessoa digita os dados na Hotmart como já fazia.
  function release(a, who) {
    if (who) {
      var url = new URL(a.href);
      if (isEduzz(url)) {
        // A origem do anúncio fica como está. Sem ela, o código vai também no utm_content.
        url.searchParams.set("trk", who.code);
        if (!url.searchParams.get("utm_content")) url.searchParams.set("utm_content", who.code);
      } else url.searchParams.set("xcod", who.code);
      a.setAttribute("href", url.toString());
    }
    releasing = { link: a, person: who };
    try { a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, view: window })); } finally { releasing = null; }
  }
  window.addEventListener("click", function (event) {
    if (!releasing || !releasing.person || event.defaultPrevented) return;
    var a = checkoutLink(event.target);
    if (a !== releasing.link) return;
    var url = new URL(a.href);
    url.searchParams.set("name", releasing.person.name);
    if (isEduzz(url)) url.searchParams.set("phone", releasing.person.phone);
    else {
      url.searchParams.set("phoneac", releasing.person.phone.slice(0, 2));
      url.searchParams.set("phonenumber", releasing.person.phone.slice(2));
    }
    event.preventDefault();
    if (a.target === "_blank") window.open(url.toString(), "_blank", "noopener");
    else location.assign(url.toString());
  });

  document.addEventListener("click", function (event) {
    if (releasing || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var a = checkoutLink(event.target);
    if (!a) return;
    try {
      var who = recall();
      if (!who) open(a);
      event.preventDefault();
      event.stopPropagation();
      if (who) { notify(who, a.href); release(a, who); }
    } catch (_) { /* sem a janela, o link abre normal */ }
  }, true);

  function setError(input, box, message) {
    box.textContent = message;
    input.setAttribute("aria-invalid", message ? "true" : "false");
  }

  function build() {
    host = document.createElement("div");
    var root = host.attachShadow({ mode: "open" });
    root.innerHTML = '<style>' +
      ':host{all:initial}*{box-sizing:border-box}' +
      'dialog{width:min(440px,calc(100vw - 32px));max-height:calc(100dvh - 32px);overflow:auto;margin:auto;padding:28px;border:1px solid rgba(215,170,82,.5);border-radius:22px;background:#17130e;color:#fff;font-family:var(--font-geist-sans,system-ui),system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;font-size:16px;line-height:1.5;box-shadow:0 30px 90px rgba(0,0,0,.55)}' +
      'dialog::backdrop{background:rgba(6,7,8,.74)}' +
      'header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}' +
      'h2{margin:0;font-size:24px;line-height:1.2;font-weight:800;letter-spacing:-.02em;text-wrap:balance}' +
      '.x{flex:none;width:44px;height:44px;margin:-8px -10px 0 0;border:0;border-radius:50%;background:transparent;color:#d8d2c7;font-size:26px;line-height:1;cursor:pointer}' +
      '.x:hover{background:rgba(255,255,255,.08);color:#fff}' +
      'p{margin:10px 0 0;color:#d8d2c7}' +
      'label{display:block;margin-top:18px;font-weight:700;font-size:15px}' +
      'input{display:block;width:100%;height:52px;margin-top:6px;padding:0 16px;border:1px solid #8a7a5c;border-radius:12px;background:#fff;color:#15110b;font:inherit}' +
      'input::placeholder{color:#6b6557}' +
      'input[aria-invalid=true]{border-color:#ff9b8a;box-shadow:0 0 0 2px #ff9b8a}' +
      '.e{min-height:0;margin:6px 0 0;color:#ffb4a6;font-size:14px}.e:empty{display:none}' +
      '.go{display:block;width:100%;min-height:54px;margin-top:22px;padding:12px 20px;border:0;border-radius:999px;background:#d7aa52;color:#171109;font:inherit;font-weight:800;cursor:pointer}' +
      '.go:hover{background:#f4d78f}' +
      '.skip{display:block;width:100%;min-height:44px;margin-top:6px;border:0;background:transparent;color:#f4d78f;font:inherit;font-size:15px;text-decoration:underline;text-underline-offset:4px;cursor:pointer}' +
      '.skip:hover{color:#fff}' +
      'small{display:block;margin-top:10px;color:#bdb5a6;font-size:13px;line-height:1.5;text-align:center}small a{color:inherit}' +
      ':focus-visible{outline:3px solid #f4d78f;outline-offset:2px}' +
      '.t{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}' +
      '@media(max-width:520px){dialog{padding:22px}h2{font-size:22px}}' +
      '</style>' +
      '<dialog aria-labelledby="t" aria-describedby="d"><header><h2 id="t">Antes de ir pro pagamento</h2><button type="button" class="x" aria-label="Fechar">×</button></header>' +
      '<p id="d">Deixa seu nome e WhatsApp. Se der algum problema no pagamento, a gente te chama pra ajudar.</p>' +
      '<form novalidate><label for="n">Seu nome</label><input id="n" name="name" autocomplete="name" maxlength="80" aria-describedby="ne"><p class="e" id="ne" role="alert"></p>' +
      '<label for="w">Seu WhatsApp, com DDD</label><input id="w" name="tel" type="tel" inputmode="tel" autocomplete="tel-national" placeholder="(21) 99999-9999" aria-describedby="we"><p class="e" id="we" role="alert"></p>' +
      '<div class="t" aria-hidden="true"><input id="s" name="site" tabindex="-1" autocomplete="off"></div>' +
      '<button class="go" type="submit">Ir para o pagamento</button></form>' +
      '<button type="button" class="skip">Continuar sem informar</button>' +
      '<small>Usamos seu WhatsApp só pra falar desta compra. <a href="' + PRIVACY + '" target="_blank" rel="noopener">Política de privacidade</a></small></dialog>';
    var get = function (s) { return root.querySelector(s); };
    dialog = get("dialog"); form = get("form"); nameInput = get("#n"); phoneInput = get("#w");
    nameError = get("#ne"); phoneError = get("#we"); trap = get("#s");

    phoneInput.addEventListener("input", function () {
      if (phoneInput.selectionStart === phoneInput.value.length) phoneInput.value = maskPhone(phoneInput.value);
      if (phoneError.textContent && parsePhone(phoneInput.value)) setError(phoneInput, phoneError, "");
    });
    phoneInput.addEventListener("blur", function () { phoneInput.value = maskPhone(phoneInput.value); });
    nameInput.addEventListener("input", function () {
      if (nameError.textContent && parseName(nameInput.value)) setError(nameInput, nameError, "");
    });
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var name = parseName(nameInput.value);
      var phone = parsePhone(phoneInput.value);
      setError(nameInput, nameError, name ? "" : "Escreva seu nome.");
      setError(phoneInput, phoneError, phone ? "" : "Confira o número: DDD e os 9 dígitos do celular.");
      if (!name || !phone) { (name ? phoneInput : nameInput).focus(); return; }
      var a = link;
      remember({ name: name, phone: phone, code: newCode() });
      dialog.close();
      notify(person, a.href);
      release(a, person);
    });
    get(".skip").addEventListener("click", function () { var a = link; dialog.close(); release(a, null); });
    get(".x").addEventListener("click", function () { dialog.close(); });
    dialog.addEventListener("click", function (event) { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener("close", function () { if (link && link.isConnected) link.focus({ preventScroll: true }); });
    document.body.appendChild(host);
  }

  function open(a) {
    if (!dialog) build();
    if (!host.isConnected) document.body.appendChild(host);
    link = a;
    setError(nameInput, nameError, ""); setError(phoneInput, phoneError, "");
    dialog.showModal();
    nameInput.focus();
  }

  window.preCheckout = { parsePhone: parsePhone, maskPhone: maskPhone, parseName: parseName };
})();
