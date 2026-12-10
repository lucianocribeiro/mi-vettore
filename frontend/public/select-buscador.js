/*
 * Buscador para listas desplegables (toda la app + Liquidaciones).
 * Al abrir un <select> con muchas opciones aparece un cuadro para escribir y filtrar:
 * busca cualquier parte del texto, sin importar mayúsculas ni acentos, y todas las
 * palabras en cualquier orden ("apel" encuentra "Nombre Apellido").
 * Elegir una opción cambia el <select> real y dispara "change", así React y
 * Liquidaciones reciben el cambio como siempre. En celulares queda la lista nativa.
 * Para excluir una lista: <select data-sin-buscador>.
 */
(function () {
  if (window.__selectBuscador) return;
  window.__selectBuscador = true;

  var MIN_OPCIONES = 8;
  var fino = window.matchMedia && window.matchMedia("(pointer: fine)").matches;
  if (!fino) return;

  var norm = function (s) {
    return String(s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  };

  var abierto = null; // { sel, box, input, list, items, activo }

  function aplica(sel) {
    if (!sel || sel.tagName !== "SELECT") return false;
    if (sel.multiple || sel.disabled || sel.size > 1) return false;
    if (sel.hasAttribute("data-sin-buscador")) return false;
    return sel.options.length >= MIN_OPCIONES;
  }

  function opaco(c) {
    return c && c !== "transparent" && !/rgba\([^)]*,\s*0\)$/.test(c);
  }
  function fondoDe(el) {
    for (var e = el; e && e.nodeType === 1; e = e.parentElement) {
      var c = getComputedStyle(e).backgroundColor;
      if (opaco(c)) return c;
    }
    return document.documentElement.classList.contains("dark") ? "#0f1f38" : "#ffffff";
  }

  function cerrar(volverFoco) {
    if (!abierto) return;
    var sel = abierto.sel;
    abierto.box.remove();
    abierto = null;
    window.removeEventListener("scroll", reubicar, true);
    window.removeEventListener("resize", reubicar);
    if (volverFoco) try { sel.focus({ preventScroll: true }); } catch (e) {}
  }

  function elegir(opt) {
    var sel = abierto && abierto.sel;
    cerrar(true);
    if (!sel || !opt || opt.disabled) return;
    if (sel.value === opt.value && sel.selectedIndex === opt.index) return;
    var setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    setter.call(sel, opt.value);
    sel.selectedIndex = opt.index;
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function reubicar() {
    if (!abierto) return;
    var r = abierto.sel.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) return cerrar(false);
    var box = abierto.box;
    var alto = Math.min(340, Math.max(160, window.innerHeight - r.bottom - 12));
    var arriba = window.innerHeight - r.bottom < 200 && r.top > window.innerHeight - r.bottom;
    if (arriba) alto = Math.min(340, r.top - 12);
    box.style.left = Math.max(4, Math.min(r.left, window.innerWidth - Math.max(r.width, 240) - 4)) + "px";
    box.style.width = Math.max(r.width, 240) + "px";
    box.style.maxHeight = alto + "px";
    box.style.top = arriba ? r.top - Math.min(alto, box.offsetHeight || alto) - 2 + "px" : r.bottom + 2 + "px";
  }

  function pintar() {
    var a = abierto;
    var q = norm(a.input.value).split(" ").filter(Boolean);
    a.list.innerHTML = "";
    a.items = [];
    var opts = a.sel.options;
    for (var i = 0; i < opts.length; i++) {
      var o = opts[i];
      if (o.hidden) continue;
      var t = norm(o.text);
      if (q.length && (o.value === "" || !q.every(function (w) { return t.indexOf(w) >= 0; }))) continue;
      var it = document.createElement("div");
      it.textContent = o.text;
      it.setAttribute("role", "option");
      it.style.cssText = "padding:6px 10px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-radius:4px;" +
        (o.disabled ? "opacity:.45;cursor:default;" : "") + (o.index === a.sel.selectedIndex ? "font-weight:600;" : "");
      it.__opt = o;
      a.list.appendChild(it);
      a.items.push(it);
    }
    if (!a.items.length) {
      var v = document.createElement("div");
      v.textContent = "Sin resultados";
      v.style.cssText = "padding:8px 10px;opacity:.6;font-style:italic";
      a.list.appendChild(v);
    }
    var ini = 0;
    if (!q.length) a.items.forEach(function (it, i) { if (it.__opt.index === a.sel.selectedIndex) ini = i; });
    marcar(ini);
  }

  function marcar(i) {
    var a = abierto;
    if (!a.items.length) { a.activo = -1; return; }
    a.activo = Math.max(0, Math.min(i, a.items.length - 1));
    a.items.forEach(function (it, j) {
      it.style.background = j === a.activo ? "rgba(59,130,246,.35)" : "";
    });
    var el = a.items[a.activo];
    if (el) el.scrollIntoView({ block: "nearest" });
  }

  function abrir(sel, texto) {
    cerrar(false);
    var cs = getComputedStyle(sel);
    var fondo = fondoDe(sel);
    var box = document.createElement("div");
    box.setAttribute("data-select-buscador", "");
    box.style.cssText =
      "position:fixed;z-index:2147483000;display:flex;flex-direction:column;box-sizing:border-box;" +
      "border:1px solid rgba(127,127,127,.45);border-radius:8px;box-shadow:0 10px 30px rgba(0,0,0,.35);padding:6px;" +
      "background:" + fondo + ";color:" + cs.color + ";font-family:" + cs.fontFamily + ";font-size:" + cs.fontSize + ";";
    var input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Escribí para buscar…";
    input.autocomplete = "off";
    input.style.cssText =
      "box-sizing:border-box;width:100%;margin:0 0 6px;padding:6px 8px;border-radius:6px;outline:none;" +
      "border:1px solid rgba(127,127,127,.55);background:transparent;color:inherit;font:inherit;";
    var list = document.createElement("div");
    list.setAttribute("role", "listbox");
    list.style.cssText = "overflow-y:auto;flex:1 1 auto;min-height:0";
    box.appendChild(input);
    box.appendChild(list);
    // Dentro del mismo diálogo/modal que el select, para no quedar tapado.
    (sel.closest("dialog") || document.body).appendChild(box);
    abierto = { sel: sel, box: box, input: input, list: list, items: [], activo: -1 };
    input.value = texto || "";
    pintar();
    reubicar();
    window.addEventListener("scroll", reubicar, true);
    window.addEventListener("resize", reubicar);
    input.focus();

    input.addEventListener("input", pintar);
    input.addEventListener("keydown", function (e) {
      if (!abierto) return;
      if (e.key === "ArrowDown") { e.preventDefault(); marcar(abierto.activo + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); marcar(abierto.activo - 1); }
      else if (e.key === "Enter") { e.preventDefault(); var it = abierto.items[abierto.activo]; if (it) elegir(it.__opt); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cerrar(true); }
      else if (e.key === "Tab") { cerrar(false); }
    });
    list.addEventListener("mousedown", function (e) { e.preventDefault(); });
    list.addEventListener("click", function (e) {
      var it = e.target.closest && e.target.closest("[role=option]");
      if (it && it.__opt) elegir(it.__opt);
    });
    list.addEventListener("mousemove", function (e) {
      var it = e.target.closest && e.target.closest("[role=option]");
      if (it && abierto) { var i = abierto.items.indexOf(it); if (i >= 0 && i !== abierto.activo) marcar(i); }
    });
  }

  document.addEventListener("mousedown", function (e) {
    if (abierto && abierto.box.contains(e.target)) return;
    var sel = e.target && e.target.closest ? e.target.closest("select") : null;
    if (e.button === 0 && aplica(sel)) {
      e.preventDefault();
      if (abierto && abierto.sel === sel) return cerrar(true);
      try { sel.focus({ preventScroll: true }); } catch (x) {}
      abrir(sel, "");
      return;
    }
    cerrar(false);
  }, true);

  // Con el foco en la lista: escribir una letra, Enter, espacio o Alt+↓ abre el buscador.
  document.addEventListener("keydown", function (e) {
    var sel = e.target;
    if (abierto || !aplica(sel) || e.ctrlKey || e.metaKey) return;
    var letra = e.key && e.key.length === 1 && e.key !== " " && !e.altKey;
    if (letra || e.key === "Enter" || e.key === " " || (e.altKey && e.key === "ArrowDown") || e.key === "F4") {
      e.preventDefault();
      abrir(sel, letra ? e.key : "");
    }
  }, true);
})();
