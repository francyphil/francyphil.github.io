/**
 * catalog.js — Logica comune per le pagine catalogo (Regno, Trieste A, Libia, …).
 *
 * Uso: nella pagina HTML definire un oggetto CATALOG_CONFIG prima di includere questo script:
 *
 *   <script>
 *     var CATALOG_CONFIG = {
 *       jsonFile: "targhetteRegno.json",
 *       // Funzione che, dato un record, ritorna il path dell'immagine preview
 *       getImgPath: function(r) {
 *         return `jpg/prev_${r["Targhetta Ufficio"]}${(r["extra"]) ? ('_' + (r["extra"]).toString().trim()) : ''}.jpeg`;
 *       },
 *       // (opzionale) Funzione extra per personalizzare le celle della tabella.
 *       // Riceve (td, campo, valore, record). Ritorna true se ha gestito la cella,
 *       // false per usare il comportamento di default.
 *       customCell: function(td, campo, val, record) { ... }
 *     };
 *   </script>
 *   <script src="/catalog.js"></script>
 */

(function () {
  "use strict";

  const CFG = window.CATALOG_CONFIG || {};
  if (!CFG.jsonFile) {
    console.error("CATALOG_CONFIG.jsonFile non definito");
    return;
  }
  if (!CFG.getImgPath) {
    console.error("CATALOG_CONFIG.getImgPath non definito");
    return;
  }

  let data = [],
    immagini = [],
    datiImmagini = [],
    lightboxIndex = 0,
    currentPage = 1,
    datarioLinksByContext = new Map(),
    ornaghiTypeCatalog = null,
    ornaghiTypeCatalogPromise = null,
    ornaghiTypeGroups = null,
    ornaghiTypeIndexPromise = null,
    imageAvailabilityCache = new Map(),
    imageCheckQueue = [],
    activeImageChecks = 0,
    renderVersion = 0;

  const MAX_CONCURRENT_IMAGE_CHECKS = 8;
  const excelExportButtons = [];

  function loadXlsxLibrary() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (window.catalogXlsxLoading) return window.catalogXlsxLoading;

    window.catalogXlsxLoading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/services/vendor/xlsx.full.min.js";
      script.onload = () => {
        if (window.XLSX) resolve(window.XLSX);
        else reject(new Error("Libreria Excel non disponibile"));
      };
      script.onerror = () => reject(new Error("Impossibile caricare la libreria Excel"));
      document.head.appendChild(script);
    });

    return window.catalogXlsxLoading;
  }

  async function downloadCatalogExcel(button) {
    const originalLabel = button.textContent;
    button.disabled = true;
    button.textContent = "Preparazione...";

    try {
      const xlsx = await loadXlsxLibrary();
      const filteredRecords = filtraDati(data);
      const exportRecords = await applicaSchema(filteredRecords, "tabella");
      const fields = getCampi();
      const headers = Array.from(document.querySelectorAll("#trTitoli th")).map(
        (header) => header.textContent.trim(),
      );
      const rows = exportRecords.map((record) =>
        fields.map((field) => {
          const value = record[field];
          if (Array.isArray(value)) return value.join(", ");
          return value == null ? "" : value;
        }),
      );
      const worksheet = xlsx.utils.aoa_to_sheet([headers, ...rows]);
      if (worksheet["!ref"]) {
        worksheet["!autofilter"] = { ref: worksheet["!ref"] };
      }
      worksheet["!cols"] = fields.map((field, index) => {
        const longestValue = rows.reduce((longest, row) => {
          return Math.max(longest, String(row[index] ?? "").length);
        }, headers[index].length);
        return { wch: Math.min(Math.max(longestValue + 2, 12), 48) };
      });

      const workbook = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(workbook, worksheet, "Catalogo");
      const catalogName = (document.querySelector("h1")?.textContent || "catalogo")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "catalogo";
      const date = new Date().toISOString().slice(0, 10);
      xlsx.writeFile(workbook, `${catalogName}-${date}.xlsx`, { compression: true });
    } catch (error) {
      console.error("Errore esportazione Excel:", error);
      window.alert("Non è stato possibile generare il file Excel.");
    } finally {
      button.textContent = originalLabel;
      button.disabled = false;
    }
  }

  function createExcelExportButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "catalog-export-button";
    button.textContent = "↓ Excel";
    button.disabled = true;
    button.title = "Scarica tutti i risultati filtrati in formato Excel";
    button.setAttribute("aria-label", button.title);
    button.addEventListener("click", () => downloadCatalogExcel(button));
    excelExportButtons.push(button);
    return button;
  }

  const desktopExportActions = document.createElement("div");
  desktopExportActions.className = "catalog-export-actions";
  const loadingIndicator = document.getElementById("loadingIndicator");
  if (loadingIndicator) {
    loadingIndicator.setAttribute("role", "status");
    loadingIndicator.setAttribute("aria-live", "polite");
    desktopExportActions.appendChild(loadingIndicator);
  }
  desktopExportActions.appendChild(createExcelExportButton());
  document.querySelector(".controlli-wrapper")?.appendChild(desktopExportActions);

  // ── Utilità ──────────────────────────────────────────────────────────

  function getCampi() {
    return Array.from(document.querySelectorAll("#trTitoli th")).map(
      (th) => th.dataset.campo,
    );
  }

  function isMobile() {
    return Math.min(window.innerWidth, window.innerHeight) <= 500;
  }

  function smartSort(a, b) {
    const na = Number(a),
      nb = Number(b);
    if (!isNaN(na) && !isNaN(nb)) return na - nb;
    return String(a).localeCompare(String(b), "it");
  }

  function verificaImmagine(record) {
    const imagePath = CFG.getImgPath(record);
    if (imageAvailabilityCache.has(imagePath)) {
      return imageAvailabilityCache.get(imagePath);
    }

    const check = new Promise((resolve) => {
      const startCheck = () => {
        activeImageChecks += 1;
        const image = new Image();
        let settled = false;

        const finish = (available) => {
          if (settled) return;
          settled = true;
          activeImageChecks -= 1;
          resolve(available);
          const nextCheck = imageCheckQueue.shift();
          if (nextCheck) nextCheck();
        };

        image.onload = () => finish(true);
        image.onerror = () => finish(false);
        image.src = imagePath;
      };

      if (activeImageChecks < MAX_CONCURRENT_IMAGE_CHECKS) {
        startCheck();
      } else {
        imageCheckQueue.push(startCheck);
      }
    });

    imageAvailabilityCache.set(imagePath, check);
    return check;
  }

  function prepareOrnaghiTypeGroups(index, records) {
    if (
      !index ||
      index.sourceRecordCount !== records.length ||
      !Array.isArray(index.groups)
    ) {
      return null;
    }

    const seenIndexes = new Set();
    const preparedGroups = [];
    for (const group of index.groups) {
      if (
        typeof group.type !== "string" ||
        !Array.isArray(group.indices) ||
        !Array.isArray(group.imageIndices)
      ) {
        return null;
      }
      const imageIndices = new Set(group.imageIndices);
      if (imageIndices.size !== group.imageIndices.length) return null;
      const groupIndexes = new Set(group.indices);
      if (groupIndexes.size !== group.indices.length) return null;

      for (const index of group.indices) {
        const record = records[index];
        if (
          !Number.isInteger(index) ||
          !record ||
          seenIndexes.has(index) ||
          String(record["Targhetta Tipo"]) !== group.type ||
          (imageIndices.has(index) && !groupIndexes.has(index))
        ) {
          return null;
        }
        seenIndexes.add(index);
      }
      for (const index of imageIndices) {
        if (!groupIndexes.has(index)) return null;
      }
      preparedGroups.push({ indices: group.indices, imageIndices });
    }

    return seenIndexes.size === records.length ? preparedGroups : null;
  }

  function loadOrnaghiTypeGroups(records) {
    if (ornaghiTypeGroups) return Promise.resolve(ornaghiTypeGroups);
    if (!CFG.ornaghiTypeIndexFile) return Promise.resolve(null);
    if (!records.length) return Promise.resolve(null);
    if (!ornaghiTypeIndexPromise) {
      ornaghiTypeIndexPromise = fetch(CFG.ornaghiTypeIndexFile)
        .then((response) => (response.ok ? response.json() : null))
        .then((index) => {
          ornaghiTypeGroups = prepareOrnaghiTypeGroups(index, records);
          if (!ornaghiTypeGroups) {
            console.warn("Indice Ornaghi Tipo assente o non aggiornato; uso il controllo runtime.");
          }
          return ornaghiTypeGroups;
        })
        .catch(() => null);
    }
    return ornaghiTypeIndexPromise;
  }

  function loadOrnaghiTypeCatalog(records) {
    if (ornaghiTypeCatalog) return Promise.resolve(ornaghiTypeCatalog);
    if (!CFG.ornaghiTypeCatalogFile || !records.length) return Promise.resolve(null);
    if (!ornaghiTypeCatalogPromise) {
      ornaghiTypeCatalogPromise = fetch(CFG.ornaghiTypeCatalogFile)
        .then((response) => (response.ok ? response.json() : null))
        .then((catalog) => {
          const sourceTypes = new Set(records.map((record) => String(record["Targhetta Tipo"])));
          const catalogTypes = new Set(
            Array.isArray(catalog)
              ? catalog.map((record) => String(record["Targhetta Tipo"]))
              : [],
          );
          if (
            !Array.isArray(catalog) ||
            catalog.length !== sourceTypes.size ||
            catalogTypes.size !== sourceTypes.size ||
            [...catalogTypes].some((type) => !sourceTypes.has(type))
          ) {
            console.warn("Catalogo Ornaghi Tipo assente o non aggiornato; uso l'indice dei candidati.");
            return null;
          }
          ornaghiTypeCatalog = catalog;
          return ornaghiTypeCatalog;
        })
        .catch(() => null);
    }
    return ornaghiTypeCatalogPromise;
  }

  function getDatarioImgPathFromLink(link, record) {
    link = String(link || "").trim();
    if (!link) return "";
    if (
      CFG.getDatarioImgPath &&
      record &&
      (link === String(record.linkDatario || "").trim() ||
        window.location.pathname.includes("/colonie/libia/"))
    ) {
      return CFG.getDatarioImgPath(record, link);
    }
    if (/^(https?:)?\//.test(link) || link.includes("/")) return link;
    if (String(CFG.jsonFile).includes("Regno") || window.location.pathname.includes("/regno/")) {
      const match = link.match(/^(.*)\.(jpeg|jpg|png)$/i);
      const circleName = match ? `${match[1]}_circle.${match[2]}` : `${link}_circle`;
      return "imgDatariRegno/" + circleName;
    }
    if (window.location.pathname.includes("/triestea/")) {
      const match = link.match(/^(.*)\.(jpeg|jpg|png)$/i);
      const circleName = match
        ? `${match[1]}_circle.${match[2]}`
        : `${link}_circle`;
      return `imgDatariTriestea/${circleName}`;
    }
    return link;
  }

  function getDatarioImgPaths(record) {
    const code = String(record.Datario || "").trim();
    const localita = String(record["Località"] || "").trim();
    const ufficio = String(record["Denominazione ufficio"] || "").trim();
    const contextKey = `${localita}\u0000${ufficio}\u0000${code}`;
    const localitaKey = `${localita}\u0000\u0000${code}`;
    const directLinks = [record.linkDatario, ...(datarioLinksByContext.get(contextKey) || [])];
    const directResolved = [...new Set(directLinks.map((link) => getDatarioImgPathFromLink(link, record)).filter(Boolean))];
    if (directResolved.length > 0) return directResolved;

    const localitaLinks = datarioLinksByContext.get(localitaKey) || [];
    return [...new Set(localitaLinks.map((link) => getDatarioImgPathFromLink(link, record)).filter(Boolean))];
  }

  function attachDatarioPreview(td, record, value) {
    if (!value) return;
    const imagePaths = getDatarioImgPaths(record);
    if (!imagePaths.length) return;

    td.classList.add("catalog-datario-cell");
    let tooltip = document.querySelector(".catalog-datario-tooltip");
    if (!tooltip) {
      tooltip = document.createElement("div");
      tooltip.className = "catalog-datario-tooltip";
      document.body.appendChild(tooltip);
    }

    const tooltipKey = imagePaths.join("\u0001") + "\u0000" + value;
    const updatePosition = (event) => {
      const offset = 14;
      const maxLeft = window.innerWidth - tooltip.offsetWidth - offset;
      const maxTop = window.innerHeight - tooltip.offsetHeight - offset;
      tooltip.style.left = Math.max(offset, Math.min(event.clientX + offset, maxLeft)) + "px";
      tooltip.style.top = Math.max(offset, Math.min(event.clientY + offset, maxTop)) + "px";
    };
    const show = (event) => {
      if (tooltip.dataset.key !== tooltipKey) {
        tooltip.innerHTML = "";
        const image = document.createElement("img");
        let imageIndex = 0;
        image.src = imagePaths[imageIndex];
        image.alt = value;
        image.onerror = () => {
          if (image.src.includes("_circle.")) {
            image.src = image.src.replace("_circle.", "_square.");
            return;
          }
          imageIndex += 1;
          if (imageIndex < imagePaths.length) {
            image.src = imagePaths[imageIndex];
          } else {
            const fallback = document.createElement("div");
            fallback.className = "catalog-datario-fallback";
            fallback.textContent = value;
            fallback.style.width = "173px";
            fallback.style.height = "173px";
            fallback.style.margin = "0 auto 6px";
            fallback.style.border = "1px solid #ddd";
            fallback.style.borderRadius = "50%";
            fallback.style.display = "flex";
            fallback.style.alignItems = "center";
            fallback.style.justifyContent = "center";
            fallback.style.fontSize = "28px";
            tooltip.replaceChild(fallback, image);
          }
        };
        tooltip.appendChild(image);
        const label = document.createElement("div");
        label.textContent = value;
        tooltip.appendChild(label);
        tooltip.dataset.key = tooltipKey;
      }
      tooltip.style.display = "block";
      updatePosition(event);
    };
    const hide = () => {
      if (tooltip.dataset.key === tooltipKey) tooltip.style.display = "none";
    };

    td.addEventListener("mouseenter", show);
    td.addEventListener("mousemove", updatePosition);
    td.addEventListener("mouseleave", hide);
  }

  // ── Stato filtri in URL ─────────────────────────────────────────────

  // encodeURIComponent per valore: preserva eventuali virgole nei valori stessi
  function codificaValori(valori) {
    return valori.map(encodeURIComponent).join(",");
  }

  function decodificaValori(stringa) {
    return stringa.split(",").map(decodeURIComponent);
  }

  function applicaStatoDaUrl() {
    const params = new URLSearchParams(window.location.search);

    document.querySelectorAll("#trFiltri .multi-select").forEach((ms) => {
      const valori = params.get("f_" + ms.dataset.campo);
      if (valori) setMultiSelectSelections(ms, decodificaValori(valori));
    });

    const periodo = params.get("periodo");
    if (periodo) {
      const valori = decodificaValori(periodo);
      setMultiSelectSelections(getDesktopPeriodoMultiSelect(), valori);
      setMultiSelectSelections(getMobilePeriodoMultiSelect(), valori);
    }

    const max = params.get("max");
    if (max) {
      document.getElementById("maxRecords").value = max;
      const mobileMax = document.getElementById("mobileMaxRecords");
      if (mobileMax) mobileMax.value = max;
    }

    const vista = params.get("vista");
    if (vista) document.getElementById("vistaSelezionata").value = vista;

    const schema = params.get("schema");
    const schemaSelect = document.getElementById("schemaCatalogazione");
    if (schema && schemaSelect) {
      schemaSelect.value = schema;
      const mobileSchema = document.getElementById("mobileSchemaCatalogazione");
      if (mobileSchema) mobileSchema.value = schema;
    }

    const pagina = parseInt(params.get("pagina"), 10);
    if (!isNaN(pagina) && pagina > 0) currentPage = pagina;
  }

  function aggiornaUrl() {
    const params = new URLSearchParams();

    document.querySelectorAll("#trFiltri .multi-select").forEach((ms) => {
      const valori = getMultiSelectValues(ms);
      if (valori.length > 0)
        params.set("f_" + ms.dataset.campo, codificaValori(valori));
    });

    const periodo = getMultiSelectValues(getDesktopPeriodoMultiSelect());
    if (periodo.length > 0) params.set("periodo", codificaValori(periodo));

    const maxRecords = document.getElementById("maxRecords").value;
    if (maxRecords !== "100") params.set("max", maxRecords);

    const vista = document.getElementById("vistaSelezionata").value;
    if (vista !== "tabella") params.set("vista", vista);

    const schema = document.getElementById("schemaCatalogazione")?.value;
    if (schema && schema !== "ornaghi_ufficio") params.set("schema", schema);

    if (currentPage > 1) params.set("pagina", currentPage);

    const query = params.toString();
    history.replaceState(
      null,
      "",
      window.location.pathname + (query ? "?" + query : ""),
    );
  }

  // ── Caricamento JSON ─────────────────────────────────────────────────

  const datarioSourceFiles = CFG.datarioSourceFiles ||
    (window.location.pathname.includes("/regno/")
      ? ["targhetteRegno.json", "OndeRegno.json", "BarreRegno.json", "SoloDatarioRegno.json"]
      : []);

  Promise.all([
    fetch(CFG.jsonFile).then((res) => res.json()),
    ...datarioSourceFiles.map((file) =>
      fetch(file).then((res) => res.json()).catch(() => []),
    ),
  ])
    .then(([json, ...datarioSources]) => {
      data = json;
      datarioSources.flat().forEach((record) => {
        const code = String(record.Datario || "").trim();
        const localita = String(record["Località"] || "").trim();
        const ufficio = String(record["Denominazione ufficio"] || "").trim();
        const link = String(record.linkDatario || "").trim();
        if (!code || !link || !localita) return;
        const keys = [
          `${localita}\u0000${ufficio}\u0000${code}`,
          `${localita}\u0000\u0000${code}`,
        ];
        keys.forEach((key) => {
          const links = datarioLinksByContext.get(key) || [];
          if (!links.includes(link)) links.push(link);
          datarioLinksByContext.set(key, links);
        });
      });
      popolaControlloPeriodo(data);
      calcolaLarghezzeFisse(data);
      costruisciFiltri(data);
      costruisciFiltriMobile(data);
      applicaStatoDaUrl();
      aggiornaOpzioniFiltri();
      updateFilterBadge();
      excelExportButtons.forEach((button) => {
        button.disabled = false;
      });
      aggiornaVisualizzazione(filtraDati(data));
      let lastWidth = window.innerWidth;
      window.addEventListener("resize", () => {
        const currentWidth = window.innerWidth;
        if (currentWidth !== lastWidth) {
          lastWidth = currentWidth;
          calcolaLarghezzeFisse(data);
          aggiornaVisualizzazione(filtraDati(data));
        }
      });
    })
    .catch(() => {
      /* se non esiste JSON, lasciare pagina vuota */
    });

  // ── Multi-select ─────────────────────────────────────────────────────

  function creaMultiSelect(campo, valoriOrdinati, onChange) {
    const wrapper = document.createElement("div");
    wrapper.className = "multi-select";
    wrapper.dataset.campo = campo;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "multi-select-btn";
    btn.innerHTML =
      '<span class="ms-label">Tutti</span><span class="ms-arrow">▼</span>';

    const panel = document.createElement("div");
    panel.className = "multi-select-panel";

    // Barra di ricerca
    const search = document.createElement("input");
    search.type = "text";
    search.className = "ms-search";
    search.placeholder = "Cerca…";

    function filterOptions() {
      const q = search.value.toLowerCase().trim();
      panel.querySelectorAll("label.ms-option").forEach((lbl) => {
        const valAttr = lbl.dataset.value || "";
        const matches = valAttr.includes(q) || lbl.textContent.toLowerCase().includes(q);
        lbl.classList.toggle("ms-hidden", q && !matches);
      });
    }

    search.addEventListener("input", filterOptions);
    search.addEventListener("keyup", filterOptions);
    search.addEventListener("change", filterOptions);
    search.addEventListener("compositionend", filterOptions);
    search.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      if (!search.value.trim()) return;
      const visibili = Array.from(
        panel.querySelectorAll("label.ms-option"),
      ).filter(
        (lbl) =>
          !lbl.classList.contains("ms-hidden") && lbl.style.display !== "none",
      );
      if (!visibili.length) return;
      visibili.forEach((lbl) => {
        lbl.querySelector("input[type=checkbox]").checked = true;
      });
      search.value = "";
      filterOptions();
      aggiornaMultiSelectLabel(wrapper);
      onChange();
    });
    panel.appendChild(search);

    // Azioni: seleziona tutto / deseleziona tutto
    const actions = document.createElement("div");
    actions.className = "ms-actions";
    const btnAll = document.createElement("button");
    btnAll.type = "button";
    btnAll.textContent = "Tutti";
    btnAll.addEventListener("click", () => {
      panel
        .querySelectorAll("input[type=checkbox]")
        .forEach((cb) => (cb.checked = true));
      aggiornaMultiSelectLabel(wrapper);
      onChange();
    });
    const btnNone = document.createElement("button");
    btnNone.type = "button";
    btnNone.textContent = "Nessuno";
    btnNone.addEventListener("click", () => {
      panel
        .querySelectorAll("input[type=checkbox]")
        .forEach((cb) => (cb.checked = false));
      aggiornaMultiSelectLabel(wrapper);
      onChange();
    });
    actions.appendChild(btnAll);
    actions.appendChild(btnNone);
    panel.appendChild(actions);

    // Checkbox per ogni valore
    valoriOrdinati.forEach((v) => {
      const lbl = document.createElement("label");
      lbl.className = "ms-option";
      lbl.dataset.value = String(v).toLowerCase();
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = v;
      cb.addEventListener("change", () => {
        aggiornaMultiSelectLabel(wrapper);
        onChange();
      });
      // Handler esplicito per iOS: il relay nativo del <label> non è affidabile
      // dentro container overflow-y:auto. Gestiamo noi il toggle.
      lbl.addEventListener("click", (e) => {
        if (e.target === cb) return; // click diretto sulla checkbox: lascia agire il browser
        e.preventDefault();         // blocca il relay nativo del label
        cb.checked = !cb.checked;
        cb.dispatchEvent(new Event("change"));
      });
      lbl.appendChild(cb);
      lbl.appendChild(document.createTextNode(String(v)));
      panel.appendChild(lbl);
    });

    wrapper.appendChild(btn);
    document.body.appendChild(panel);
    wrapper._panel = panel;

    function posizionaPannello() {
      // Se il pannello e' dentro il wrapper (layout mobile), usa il normale flusso.
      if (panel.parentNode !== document.body) {
        panel.style.top = "";
        panel.style.left = "";
        panel.style.minWidth = "";
        return;
      }
      const rect = btn.getBoundingClientRect();
      panel.style.top = rect.bottom + "px";
      panel.style.left = rect.left + "px";
      panel.style.minWidth = Math.max(200, rect.width) + "px";
    }

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const inMobileFilterPanel = !!wrapper.closest("#mobileFilterPanel");

      if (inMobileFilterPanel && panel.parentNode === document.body) {
        wrapper.appendChild(panel);
      }

      const openPanels = inMobileFilterPanel
        ? document.querySelectorAll("#mobileFilterPanel .multi-select-panel.open")
        : document.querySelectorAll(".multi-select-panel.open");
      openPanels.forEach((p) => {
        if (p !== panel) p.classList.remove("open");
      });

      panel.classList.toggle("open");
      if (panel.classList.contains("open")) {
        posizionaPannello();
        search.value = "";
        search.dispatchEvent(new Event("input"));
        search.focus();
      }
    });

    window.addEventListener(
      "scroll",
      () => {
        if (panel.classList.contains("open")) posizionaPannello();
      },
      true,
    );
    window.addEventListener("resize", () => {
      if (panel.classList.contains("open")) posizionaPannello();
    });

    return wrapper;
  }

  function aggiornaMultiSelectLabel(wrapper) {
    const btn = wrapper.querySelector(".ms-label");
    const panel =
      wrapper._panel || wrapper.querySelector(".multi-select-panel");
    if (!panel) return;
    const checkboxes = panel.querySelectorAll(
      ".ms-option input[type=checkbox]",
    );
    const checked = Array.from(checkboxes).filter((cb) => cb.checked);
    const btnEl = wrapper.querySelector(".multi-select-btn");
    if (checked.length === 0 || checked.length === checkboxes.length) {
      btn.textContent = "Tutti";
      btnEl.classList.remove("has-selection");
    } else if (checked.length === 1) {
      btn.textContent = checked[0].value;
      btnEl.classList.add("has-selection");
    } else {
      btn.textContent = checked.length + " selezionati";
      btnEl.classList.add("has-selection");
    }
  }

  function getMultiSelectValues(wrapper) {
    if (!wrapper) return [];
    const panel =
      wrapper._panel || wrapper.querySelector(".multi-select-panel");
    if (!panel) return [];
    const checkboxes = panel.querySelectorAll(
      ".ms-option input[type=checkbox]",
    );
    const checked = Array.from(checkboxes).filter((cb) => cb.checked);
    if (checked.length === 0 || checked.length === checkboxes.length) return [];
    return checked.map((cb) => cb.value);
  }

  document.addEventListener("click", (e) => {
    if (
      !e.target.closest(".multi-select") &&
      !e.target.closest(".multi-select-panel")
    ) {
      document
        .querySelectorAll(".multi-select-panel.open")
        .forEach((p) => p.classList.remove("open"));
    }
  });

  // ── Larghezze colonne ────────────────────────────────────────────────

  function calcolaLarghezzeFisse(records) {
    if (isMobile()) return;
    const campi = getCampi();
    const thList = document.querySelectorAll("#trTitoli th");
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.font = "14px sans-serif";

    const MIN_WIDTH = 50;
    const PADDING = 30;

    const larghezze = campi.map((campo, i) => {
      let maxW = ctx.measureText(thList[i].textContent).width;
      const campione = records.slice(0, 500);
      campione.forEach((r) => {
        let val = r[campo];
        if (val == null) return;
        if (Array.isArray(val)) val = val.join(", ");
        const w = ctx.measureText(String(val)).width;
        if (w > maxW) maxW = w;
      });
      return Math.max(MIN_WIDTH, Math.ceil(maxW + PADDING));
    });

    const totalWidth = larghezze.reduce((s, w) => s + w, 0);
    thList.forEach((th, i) => {
      th.style.width = ((larghezze[i] / totalWidth) * 100).toFixed(2) + "%";
    });

    document.getElementById("tabellaFiltri").style.width = "100%";
  }

  function setMultiSelectSelections(ms, selectedValues) {
    if (!ms) return;
    const selected = new Set((selectedValues || []).map(String));
    const panel = ms._panel || ms.querySelector(".multi-select-panel");
    if (!panel) return;
    panel
      .querySelectorAll(".ms-option input[type=checkbox]")
      .forEach((cb) => {
        cb.checked = selected.has(cb.value);
      });
    aggiornaMultiSelectLabel(ms);
  }

  function getDesktopPeriodoMultiSelect() {
    const container = document.getElementById("periodoSelezionato");
    return container ? container._periodoMultiSelect || null : null;
  }

  function getMobilePeriodoMultiSelect() {
    const panel = document.getElementById("mobileFilterPanel");
    return panel ? panel._mobilePeriodoMultiSelect || null : null;
  }

  function popolaControlloPeriodo(records) {
    const container = document.getElementById("periodoSelezionato");
    if (!container) return;

    const currentValues = getMultiSelectValues(getDesktopPeriodoMultiSelect());
    const periodi = Array.from(
      new Set(
        records
          .map((r) => r.Periodo)
          .filter((v) => v != null && String(v).trim() !== "")
          .map((v) => String(v)),
      ),
    ).sort(smartSort);

    const oldMs = getDesktopPeriodoMultiSelect();
    if (oldMs && oldMs._panel && oldMs._panel.parentNode) {
      oldMs._panel.parentNode.removeChild(oldMs._panel);
    }

    container.innerHTML = "";
    const ms = creaMultiSelect("Periodo", periodi, () => {
      const mobileMs = getMobilePeriodoMultiSelect();
      setMultiSelectSelections(mobileMs, getMultiSelectValues(ms));
      currentPage = 1;
      updateFilterBadge();
      aggiornaVisualizzazione(filtraDati(data));
    });

    container.appendChild(ms);
    container._periodoMultiSelect = ms;
    setMultiSelectSelections(ms, currentValues);
  }

  // ── Filtri desktop ───────────────────────────────────────────────────

  function costruisciFiltri(records) {
    const trFiltri = document.getElementById("trFiltri");
    trFiltri.innerHTML = "";
    if (!records.length) return;

    const campi = getCampi();
    campi.forEach((campo) => {
      if (campo === "Periodo") {
        const th = document.createElement("th");
        trFiltri.appendChild(th);
        return;
      }

      const th = document.createElement("th");
      const valori = new Set();
      records.forEach((r) => {
        const v = r[campo];
        if (Array.isArray(v)) v.forEach((x) => valori.add(x));
        else if (v != null) valori.add(v);
      });

      const valoriOrdinati = Array.from(valori).sort(smartSort);
      const ms = creaMultiSelect(campo, valoriOrdinati, () => {
        aggiornaOpzioniFiltri();
        aggiornaVisualizzazione(filtraDati(data));
      });

      th.appendChild(ms);
      trFiltri.appendChild(th);
    });
  }

  // ── Filtri mobile ────────────────────────────────────────────────────

  function costruisciFiltriMobile(records) {
    const panel = document.getElementById("mobileFilterPanel");
    panel.innerHTML = "";
    if (!records.length) return;

    const thList = document.querySelectorAll("#trTitoli th");
    const campi = getCampi();

    campi.forEach((campo, idx) => {
      if (campo === "Periodo") return;

      const valori = new Set();
      records.forEach((r) => {
        const v = r[campo];
        if (Array.isArray(v)) v.forEach((x) => valori.add(x));
        else if (v != null) valori.add(v);
      });
      if (valori.size > 500 || valori.size <= 1) return;

      const fieldLabel = document.createElement("div");
      fieldLabel.className = "mobile-filter-label";
      fieldLabel.textContent = thList[idx].textContent;

      const valoriOrdinati = Array.from(valori).sort(smartSort);
      const ms = creaMultiSelect(campo, valoriOrdinati, () => {
        sincronizzaFiltri(campo, "mobile");
        aggiornaOpzioniFiltri();
        updateFilterBadge();
        aggiornaVisualizzazione(filtraDati(data));
      });

      fieldLabel.appendChild(ms);
      panel.appendChild(fieldLabel);
    });

    // Controlli mobile: Max record + Schema
    const controlsDiv = document.createElement("div");
    controlsDiv.className = "mobile-panel-controls";

    const maxLabel = document.createElement("label");
    maxLabel.textContent = "Max record";
    const maxSelect = document.createElement("select");
    maxSelect.id = "mobileMaxRecords";
    ["100", "200", "500", "all"].forEach((v) => {
      const opt = document.createElement("option");
      opt.value = v;
      opt.textContent = v === "all" ? "Tutti" : v;
      maxSelect.appendChild(opt);
    });
    maxSelect.addEventListener("change", () => {
      document.getElementById("maxRecords").value = maxSelect.value;
      aggiornaVisualizzazione(filtraDati(data));
    });
    maxLabel.appendChild(maxSelect);
    controlsDiv.appendChild(maxLabel);

    if (document.getElementById("schemaCatalogazione")) {
      const schemaLabel = document.createElement("label");
      schemaLabel.textContent = "Schema";
      const schemaSelect = document.createElement("select");
      schemaSelect.id = "mobileSchemaCatalogazione";
      [
        { v: "ornaghi_ufficio", t: "Ornaghi Ufficio" },
        { v: "ornaghi_tipo", t: "Ornaghi Tipo" },
      ].forEach((o) => {
        const opt = document.createElement("option");
        opt.value = o.v;
        opt.textContent = o.t;
        schemaSelect.appendChild(opt);
      });
      schemaSelect.addEventListener("change", () => {
        const desktopSchema = document.getElementById("schemaCatalogazione");
        if (!desktopSchema) return;
        desktopSchema.value = schemaSelect.value;
        aggiornaVisualizzazione(filtraDati(data));
      });
      schemaLabel.appendChild(schemaSelect);
      controlsDiv.appendChild(schemaLabel);
    }

    const periodoLabel = document.createElement("label");
    periodoLabel.textContent = "Periodo";
    const periodi = Array.from(
      new Set(
        records
          .map((r) => r.Periodo)
          .filter((v) => v != null && String(v).trim() !== "")
          .map((v) => String(v)),
      ),
    ).sort(smartSort);

    const periodoMs = creaMultiSelect("Periodo", periodi, () => {
      const desktopMs = getDesktopPeriodoMultiSelect();
      setMultiSelectSelections(desktopMs, getMultiSelectValues(periodoMs));
      currentPage = 1;
      updateFilterBadge();
      aggiornaVisualizzazione(filtraDati(data));
    });

    panel._mobilePeriodoMultiSelect = periodoMs;
    setMultiSelectSelections(periodoMs, getMultiSelectValues(getDesktopPeriodoMultiSelect()));

    periodoLabel.appendChild(periodoMs);
    controlsDiv.appendChild(periodoLabel);
    panel.appendChild(controlsDiv);

    // Pulsante azzera
    const resetBtn = document.createElement("button");
    resetBtn.className = "reset-filters";
    resetBtn.textContent = "Azzera filtri";
    resetBtn.addEventListener("click", () => {
      document.querySelectorAll(".multi-select").forEach((ms) => {
        const p = ms._panel || ms.querySelector(".multi-select-panel");
        if (p)
          p.querySelectorAll(".ms-option input[type=checkbox]").forEach(
            (cb) => (cb.checked = false),
          );
        aggiornaMultiSelectLabel(ms);
      });
      const desktopMs = getDesktopPeriodoMultiSelect();
      const mobileMs = getMobilePeriodoMultiSelect();
      setMultiSelectSelections(desktopMs, []);
      setMultiSelectSelections(mobileMs, []);
      aggiornaOpzioniFiltri();
      updateFilterBadge();
      aggiornaVisualizzazione(filtraDati(data));
    });
    const mobileActions = document.createElement("div");
    mobileActions.className = "mobile-filter-actions";
    mobileActions.append(createExcelExportButton(), resetBtn);
    panel.appendChild(mobileActions);
  }

  function toggleMobileFilters() {
    const btn = document.getElementById("mobileFilterToggle");
    const panel = document.getElementById("mobileFilterPanel");
    btn.classList.toggle("open");
    panel.classList.toggle("open");
  }

  function updateFilterBadge() {
    const panel = document.getElementById("mobileFilterPanel");
    const mobilePeriodoMs = getMobilePeriodoMultiSelect();
    const multiSelects = panel.querySelectorAll(".multi-select");
    let activeCount = 0;
    multiSelects.forEach((ms) => {
      if (ms === mobilePeriodoMs) return; // già contato separatamente
      if (getMultiSelectValues(ms).length > 0) activeCount++;
    });
    if (getMultiSelectValues(mobilePeriodoMs).length > 0) {
      activeCount++;
    }
    const badge = document.getElementById("filterBadge");
    if (activeCount > 0) {
      badge.textContent = activeCount;
      badge.style.display = "inline";
    } else {
      badge.style.display = "none";
    }
  }

  // ── Sincronizzazione filtri ──────────────────────────────────────────

  function sincronizzaFiltri(campo, sorgente) {
    const desktopMs = document.querySelector(
      `#trFiltri .multi-select[data-campo="${campo}"]`,
    );
    const mobileMs = document.querySelector(
      `#mobileFilterPanel .multi-select[data-campo="${campo}"]`,
    );
    if (!desktopMs || !mobileMs) return;

    const [src, dst] =
      sorgente === "mobile"
        ? [mobileMs, desktopMs]
        : [desktopMs, mobileMs];
    const srcChecked = new Set(getMultiSelectValues(src));

    const dstPanel =
      dst._panel || dst.querySelector(".multi-select-panel");
    if (!dstPanel) return;
    dstPanel
      .querySelectorAll(".ms-option input[type=checkbox]")
      .forEach((cb) => {
        cb.checked = srcChecked.has(cb.value);
      });
    aggiornaMultiSelectLabel(dst);
  }

  // ── Filtraggio dati ──────────────────────────────────────────────────

  function filtraDati(records) {
    const multiSelects = document.querySelectorAll(
      "#trFiltri .multi-select",
    );
    const filtri = {};
    multiSelects.forEach((ms) => {
      const vals = getMultiSelectValues(ms);
      if (vals.length > 0) filtri[ms.dataset.campo] = vals;
    });

    const periodoSelezionatiDesktop = getMultiSelectValues(
      getDesktopPeriodoMultiSelect(),
    );
    const periodoSelezionatiMobile = getMultiSelectValues(
      getMobilePeriodoMultiSelect(),
    );
    const periodoSelezionati = periodoSelezionatiDesktop.length
      ? periodoSelezionatiDesktop
      : periodoSelezionatiMobile;

    return records.filter((r) => {
      if (
        periodoSelezionati.length > 0 &&
        !periodoSelezionati.includes(String(r.Periodo || ""))
      ) {
        return false;
      }

      for (const [campo, valoriAccettati] of Object.entries(filtri)) {
        const val = r[campo];
        if (Array.isArray(val)) {
          if (!val.some((v) => valoriAccettati.includes(String(v))))
            return false;
        } else {
          if (!valoriAccettati.includes(String(val))) return false;
        }
      }
      return true;
    });
  }

  // ── Aggiorna opzioni filtri a cascata ────────────────────────────────

  function aggiornaOpzioniFiltri() {
    const desktopMultiSelects = Array.from(
      document.querySelectorAll("#trFiltri .multi-select"),
    );

    const filtriAttivi = {};
    desktopMultiSelects.forEach((ms) => {
      const vals = getMultiSelectValues(ms);
      if (vals.length > 0) filtriAttivi[ms.dataset.campo] = vals;
    });

    desktopMultiSelects.forEach((ms) => {
      const campo = ms.dataset.campo;

      const recordFiltrati = data.filter((r) => {
        for (const [c, valoriAccettati] of Object.entries(filtriAttivi)) {
          if (c === campo) continue;
          const val = r[c];
          if (Array.isArray(val)) {
            if (!val.some((v) => valoriAccettati.includes(String(v))))
              return false;
          } else {
            if (!valoriAccettati.includes(String(val))) return false;
          }
        }
        return true;
      });

      const valoriPossibili = new Set();
      recordFiltrati.forEach((r) => {
        const v = r[campo];
        if (Array.isArray(v))
          v.forEach((x) => valoriPossibili.add(String(x)));
        else if (v != null) valoriPossibili.add(String(v));
      });

      const msPanel =
        ms._panel || ms.querySelector(".multi-select-panel");
      if (!msPanel) return;
      msPanel.querySelectorAll(".ms-option").forEach((lbl) => {
        const cb = lbl.querySelector("input[type=checkbox]");
        const possibile = valoriPossibili.has(cb.value);
        lbl.style.display = possibile ? "" : "none";
        if (!possibile && cb.checked) {
          cb.checked = false;
        }
      });
      aggiornaMultiSelectLabel(ms);
    });

    // Sincronizza i filtri mobile con quelli desktop
    const mobileMultiSelects = document.querySelectorAll(
      "#mobileFilterPanel .multi-select",
    );
    mobileMultiSelects.forEach((mMs) => {
      const campo = mMs.dataset.campo;
      const dMs = document.querySelector(
        `#trFiltri .multi-select[data-campo="${campo}"]`,
      );
      if (!dMs) return;

      const dPanel =
        dMs._panel || dMs.querySelector(".multi-select-panel");
      if (!dPanel) return;
      const dCheckboxes = dPanel.querySelectorAll(
        ".ms-option input[type=checkbox]",
      );
      const dStates = {};
      const dVisible = {};
      dCheckboxes.forEach((cb) => {
        dStates[cb.value] = cb.checked;
        dVisible[cb.value] = cb.closest(".ms-option").style.display;
      });

      const mPanel =
        mMs._panel || mMs.querySelector(".multi-select-panel");
      if (!mPanel) return;
      mPanel.querySelectorAll(".ms-option").forEach((lbl) => {
        const cb = lbl.querySelector("input[type=checkbox]");
        if (cb.value in dStates) {
          cb.checked = dStates[cb.value];
          lbl.style.display = dVisible[cb.value];
        }
      });
      aggiornaMultiSelectLabel(mMs);
    });
  }

  // ── Schema di catalogazione ──────────────────────────────────────────

  async function applicaSchema(records, vistaSelezionata) {
    const schema = document.getElementById("schemaCatalogazione")?.value || "ornaghi_ufficio";
    if (schema === "ornaghi_ufficio") {
      return records;
    } else if (schema === "ornaghi_tipo") {
      if (records.length === data.length) {
        const catalog = await loadOrnaghiTypeCatalog(data);
        if (catalog) return catalog;
      }

      const typeGroups = await loadOrnaghiTypeGroups(data);

      if (typeGroups) {
        const activeRecords = new Set(records);
        const selectedRecords = [];
        for (const group of typeGroups) {
          let firstActiveRecord = null;
          let firstActiveWithImage = null;
          for (const index of group.indices) {
            const record = data[index];
            if (!activeRecords.has(record)) continue;
            if (!firstActiveRecord) firstActiveRecord = record;
            if (group.imageIndices.has(index)) {
              firstActiveWithImage = record;
              break;
            }
          }
          const selectedRecord = firstActiveWithImage || firstActiveRecord;
          if (selectedRecord) selectedRecords.push(selectedRecord);
        }
        return selectedRecords;
      }

      const gruppi = {};
      records.forEach((r) => {
        const tipo = r["Targhetta Tipo"];
        if (!gruppi[tipo]) gruppi[tipo] = [];
        gruppi[tipo].push(r);
      });

      const gruppiPerTipo = Object.values(gruppi);
      return Promise.all(
        gruppiPerTipo.map(async (gruppo) => {
          for (const record of gruppo) {
            if (await verificaImmagine(record)) return record;
          }
          return gruppo[0];
        }),
      );
    }
    return records;
  }

  // ── Visualizzazione ──────────────────────────────────────────────────

  async function aggiornaVisualizzazione(records) {
    const currentRenderVersion = ++renderVersion;
    const loadingIndicator = document.getElementById("loadingIndicator");
    loadingIndicator.style.display = "flex";

    try {
      const vista = document.getElementById("vistaSelezionata").value;

      records = await applicaSchema(records, vista);
      if (currentRenderVersion !== renderVersion) return;

      const maxRecords = document.getElementById("maxRecords").value;
      let perPage =
        maxRecords === "all" ? records.length : parseInt(maxRecords);

      const totalPages =
        perPage === 0
          ? 1
          : Math.max(1, Math.ceil(records.length / perPage));
      if (currentPage > totalPages) currentPage = totalPages;

      const start =
        perPage === records.length ? 0 : (currentPage - 1) * perPage;
      const end =
        perPage === records.length ? records.length : start + perPage;
      let mostrati = records.slice(start, end);

      renderPagination(records.length, perPage, currentPage);

      // ===== MOBILE =====
      if (isMobile()) {
        const isLandscape = window.matchMedia(
          "(orientation: landscape)",
        ).matches;

        if (isLandscape) {
          mostraTabella(mostrati);
        } else {
          mostraTabella([]);
          document.getElementById("cardContainer").style.display = "flex";
          mostraCard(mostrati);
        }
        aggiornaGrafico(records);
        return;
      }

      // ===== DESKTOP =====
      const cardContainer = document.getElementById("cardContainer");

      if (vista === "tabella" || vista === "tabella_card") {
        mostraTabella(mostrati);
      } else {
        mostraTabella([]);
      }
      if (vista === "card" || vista === "tabella_card") {
        cardContainer.style.display = "flex";
        mostraCard(mostrati);
      } else cardContainer.style.display = "none";

      aggiornaGrafico(records);
    } finally {
      if (currentRenderVersion === renderVersion) {
        aggiornaUrl();
        loadingIndicator.style.display = "none";
      }
    }
  }

  // ── Paginazione ──────────────────────────────────────────────────────

  function renderPagination(totalItems, perPage, page) {
    // include any top pagination that may have an explicit id
    const top = document.getElementById("pagination-top");
    const cls = Array.from(document.querySelectorAll(".pagination"));
    const containers = cls.slice();
    if (top) containers.unshift(top);
    if (!containers || containers.length === 0) return;

    const totalPages = perPage === 0 ? 1 : Math.max(1, Math.ceil(totalItems / perPage));

    // Pulsanti numerati: al massimo 25, ridotti se non stanno su una riga.
    containers.forEach((c) => (c.style.display = "flex"));
    const probeHost = containers[0];
    const probeDot = document.createElement("button");
    probeDot.className = "page-dot";
    const probeArrow = document.createElement("button");
    probeArrow.className = "page-arrow";
    probeHost.append(probeDot, probeArrow);
    const dotWidth = probeDot.offsetWidth;
    const arrowWidth = probeArrow.offsetWidth;
    probeDot.remove();
    probeArrow.remove();
    const gap = parseFloat(getComputedStyle(probeHost).columnGap) || 0;
    const fitting = Math.floor(
      (probeHost.clientWidth - 2 * arrowWidth - gap) / (dotWidth + gap),
    );
    const maxDots = dotWidth > 0 ? Math.max(1, Math.min(25, fitting)) : 25;

    const createArrow = (dir, currentPage, totalPages) => {
      const btn = document.createElement("button");
      btn.className = "page-arrow";
      btn.textContent = dir === "prev" ? "⟨" : "⟩";
      if (
        (dir === "prev" && currentPage <= 1) ||
        (dir === "next" && currentPage >= totalPages)
      ) {
        btn.classList.add("disabled");
      }
      btn.addEventListener("click", () => {
        if (dir === "prev") prevPage(totalPages);
        else nextPage(totalPages);
      });
      return btn;
    };

    containers.forEach((container) => {
      container.innerHTML = "";
      container.style.display = "flex";

      container.appendChild(createArrow("prev", page, totalPages));

      let startPage = Math.max(1, page - Math.floor(maxDots / 2));
      let endPage = Math.min(totalPages, startPage + maxDots - 1);
      if (endPage - startPage < maxDots - 1)
        startPage = Math.max(1, endPage - maxDots + 1);

      for (let p = startPage; p <= endPage; p++) {
        const dot = document.createElement("button");
        dot.className = "page-dot" + (p === page ? " active" : "");
        dot.textContent = p;
        dot.addEventListener("click", () => gotoPage(p));
        container.appendChild(dot);
      }

      container.appendChild(createArrow("next", page, totalPages));

      // Centra il dot attivo orizzontalmente senza toccare lo scroll verticale
      const active = container.querySelector(".page-dot.active");
      if (active && container.scrollWidth > container.clientWidth) {
        const containerRect = container.getBoundingClientRect();
        const activeRect = active.getBoundingClientRect();
        const offset = activeRect.left - containerRect.left
                     - (containerRect.width / 2) + (activeRect.width / 2);
        container.scrollLeft += offset;
      }
    });
  }

  function gotoPage(p) {
    currentPage = p;
    aggiornaVisualizzazione(filtraDati(data));
  }

  function prevPage() {
    if (currentPage > 1) {
      currentPage--;
      aggiornaVisualizzazione(filtraDati(data));
    }
  }

  function nextPage(totalPages) {
    if (currentPage < totalPages) {
      currentPage++;
      aggiornaVisualizzazione(filtraDati(data));
    }
  }

  // ── Pulsante "Azzera filtri" desktop ──────────────────────────────
  (function creaResetFiltriDesktop() {
    const wrapper = document.querySelector(".controlli-wrapper");
    if (!wrapper) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "resetFiltriDesktop";
    btn.className = "reset-filters-desktop";
    btn.textContent = "Azzera filtri";
    btn.addEventListener("click", () => {
      document.querySelectorAll(".multi-select").forEach((ms) => {
        const p = ms._panel || ms.querySelector(".multi-select-panel");
        if (p)
          p.querySelectorAll(".ms-option input[type=checkbox]").forEach(
            (cb) => (cb.checked = false),
          );
        aggiornaMultiSelectLabel(ms);
      });
      const desktopMs = getDesktopPeriodoMultiSelect();
      const mobileMs = getMobilePeriodoMultiSelect();
      setMultiSelectSelections(desktopMs, []);
      setMultiSelectSelections(mobileMs, []);
      aggiornaOpzioniFiltri();
      updateFilterBadge();
      currentPage = 1;
      aggiornaVisualizzazione(filtraDati(data));
    });
    if (desktopExportActions.parentElement) {
      desktopExportActions.appendChild(btn);
    } else {
      wrapper.appendChild(btn);
    }
  })();

  // Reset pagina quando cambia il numero per pagina o vista
  document.getElementById("maxRecords").addEventListener("change", () => {
    currentPage = 1;
    aggiornaVisualizzazione(filtraDati(data));
  });
  document
    .getElementById("vistaSelezionata")
    .addEventListener("change", () => {
      currentPage = 1;
      aggiornaVisualizzazione(filtraDati(data));
    });

  // ── Tabella ──────────────────────────────────────────────────────────

  function mostraTabella(records) {
    const tbody = document.querySelector("#tabellaFiltri tbody");
    tbody.innerHTML = "";

    const campi = getCampi();
    if (!records.length) return;

    records.forEach((r) => {
      const tr = document.createElement("tr");
      campi.forEach((c) => {
        const td = document.createElement("td");
        let val = r[c];
        if (Array.isArray(val)) val = val.join(", ");

        // Prova prima il customCell della config
        let handled = false;
        if (CFG.customCell) {
          handled = CFG.customCell(td, c, val, r);
        }

        if (!handled) {
          // Comportamento di default: link per Targhetta Tipo / Descrizione
          if (
            (c === "Targhetta Tipo" || c === "Descrizione") &&
            r.linkTarghetta &&
            r.linkTarghetta !== ""
          ) {
            const a = document.createElement("a");
            a.href = `targhetteTipo/${r.linkTarghetta}`;
            a.textContent = val;
            td.appendChild(a);
          } else {
            td.textContent = val;
          }
        }

        if (c === "Datario") attachDatarioPreview(td, r, val);

        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
  }

  // ── Card ─────────────────────────────────────────────────────────────

  function mostraCard(records) {
    const container = document.getElementById("cardContainer");
    container.innerHTML = "";
    immagini = [];
    datiImmagini = [];

    const thList = document.querySelectorAll("#trTitoli th");
    const campi = getCampi();
    const etichette = {};
    thList.forEach((th) => {
      etichette[th.dataset.campo] = th.textContent;
    });

    records.forEach((r, i) => {
      const card = document.createElement("div");
      card.className = "card";

      const imgContainer = document.createElement("div");
      imgContainer.className = "card-image-container";

      const img = document.createElement("img");
      const imgPath = CFG.getImgPath(r);
      img.src = imgPath;
      img.alt = r["Descrizione"] || "Annullo";
      img.loading = "lazy";
      img.decoding = "async";

      img.onerror = () => {
        img.style.display = "none";
        const span = document.createElement("span");
        span.textContent = "Immagine non ancora presente";
        span.style.fontSize = "12px";
        span.style.color = "#999";
        imgContainer.appendChild(span);
      };

      img.onclick = () => apriLightbox(i);
      imgContainer.appendChild(img);
      card.appendChild(imgContainer);
      datiImmagini.push(r);

      const newCard = document.createElement("h3");
      card.appendChild(newCard);

      const detailsContainer = document.createElement("div");
      detailsContainer.className = "card-details";

      campi.forEach((campo) => {
        const p = document.createElement("p");
        let val = r[campo];
        if (Array.isArray(val)) val = val.join(", ");

        const label = etichette[campo] || campo;

        if (
          campo === "Descrizione" &&
          r.linkTarghetta &&
          r.linkTarghetta !== ""
        ) {
          const a = document.createElement("a");
          a.href = `targhetteTipo/${r.linkTarghetta}`;
          a.textContent = `${label}: ${val}`;
          p.appendChild(a);
        } else {
          p.textContent = `${label}: ${val}`;
        }

        detailsContainer.appendChild(p);
      });

      card.appendChild(detailsContainer);
      container.appendChild(card);
      immagini.push(imgPath);
    });
  }

  // ── Lista compatta mobile ────────────────────────────────────────────

  function mostraListaCompatta(records) {
    const container = document.getElementById("mobileListContainer");
    container.innerHTML = "";
    immagini = [];
    datiImmagini = [];

    const countDiv = document.createElement("div");
    countDiv.className = "mobile-results-count";
    countDiv.textContent =
      records.length +
      " risultat" +
      (records.length === 1 ? "o" : "i");
    container.appendChild(countDiv);

    records.forEach((r, i) => {
      const item = document.createElement("div");
      item.className = "mobile-list-item";

      const thumb = document.createElement("div");
      thumb.className = "item-thumb";
      const imgPath = CFG.getImgPath(r);
      const img = document.createElement("img");
      img.src = imgPath;
      img.loading = "lazy";
      img.decoding = "async";
      img.onerror = () => {
        img.style.display = "none";
        const noImg = document.createElement("span");
        noImg.className = "no-img";
        noImg.textContent = "\uD83D\uDDBC";
        thumb.appendChild(noImg);
      };
      thumb.appendChild(img);

      const info = document.createElement("div");
      info.className = "item-info";

      const title = document.createElement("div");
      title.className = "item-title";
      const desc = r["Descrizione"] || "Tipo " + r["Targhetta Tipo"];
      if (r.linkTarghetta && r.linkTarghetta !== "") {
        const a = document.createElement("a");
        a.href = `targhetteTipo/${r.linkTarghetta}`;
        a.textContent = desc;
        title.appendChild(a);
      } else {
        title.textContent = desc;
      }

      const meta = document.createElement("div");
      meta.className = "item-meta";
      const parts = [];
      if (r["Località"]) parts.push(r["Località"]);
      if (r["Denominazione ufficio"])
        parts.push(r["Denominazione ufficio"]);
      if (r["Anno"]) parts.push(r["Anno"]);
      parts.forEach((part, index) => {
        if (index > 0) {
          const separator = document.createElement("span");
          separator.className = "sep";
          separator.textContent = "·";
          meta.appendChild(separator);
        }
        meta.appendChild(document.createTextNode(String(part)));
      });

      info.appendChild(title);
      info.appendChild(meta);

      item.appendChild(thumb);
      item.appendChild(info);

      item.addEventListener("click", (e) => {
        if (e.target.tagName === "A") return;
        apriLightbox(i);
      });

      container.appendChild(item);
      immagini.push(imgPath);
      datiImmagini.push(r);
    });
  }

  // ── Lightbox ─────────────────────────────────────────────────────────

  function apriLightbox(index) {
    lightboxIndex = index;
    const overlay = document.getElementById("lightboxOverlay");
    const img = document.getElementById("lightboxImage");
    const fallback = document.getElementById("fallbackText");
    const info = document.getElementById("lightboxInfo");
    img.src = immagini[index];
    img.style.display = "block";
    fallback.textContent = "";
    img.onerror = () => {
      img.style.display = "none";
      fallback.textContent = "Immagine non ancora presente";
    };
    if (info && datiImmagini[index]) {
      const r = datiImmagini[index];
      let testo = "n.\u00a0" + r["Targhetta Ufficio"];
      if (r["extra"] && r["extra"].toString().trim() !== "") {
        testo += "\u00a0·\u00a0" + r["extra"].toString().trim();
      }
      info.textContent = testo;
    }
    overlay.style.display = "flex";
  }

  function chiudiLightbox() {
    document.getElementById("lightboxOverlay").style.display = "none";
  }

  // Esponi le funzioni necessarie per i bottoni inline dell'HTML
  window.prevImage = function () {
    lightboxIndex =
      (lightboxIndex - 1 + immagini.length) % immagini.length;
    apriLightbox(lightboxIndex);
  };
  window.nextImage = function () {
    lightboxIndex = (lightboxIndex + 1) % immagini.length;
    apriLightbox(lightboxIndex);
  };
  window.chiudiLightbox = chiudiLightbox;

  // Swipe su mobile per navigare il lightbox.
  let lightboxTouchStartX = null;
  let lightboxTouchStartY = null;
  const lightboxOverlayEl = document.getElementById("lightboxOverlay");
  if (lightboxOverlayEl) {
    lightboxOverlayEl.addEventListener(
      "touchstart",
      (e) => {
        if (!e.touches || !e.touches.length) return;
        lightboxTouchStartX = e.touches[0].clientX;
        lightboxTouchStartY = e.touches[0].clientY;
      },
      { passive: true },
    );

    lightboxOverlayEl.addEventListener(
      "touchend",
      (e) => {
        if (
          lightboxTouchStartX == null ||
          lightboxTouchStartY == null ||
          !e.changedTouches ||
          !e.changedTouches.length ||
          !immagini.length
        ) {
          return;
        }

        const dx = e.changedTouches[0].clientX - lightboxTouchStartX;
        const dy = e.changedTouches[0].clientY - lightboxTouchStartY;
        const absDx = Math.abs(dx);
        const absDy = Math.abs(dy);

        lightboxTouchStartX = null;
        lightboxTouchStartY = null;

        if (absDx < 50 || absDx <= absDy) return;
        if (dx < 0) window.nextImage();
        else window.prevImage();
      },
      { passive: true },
    );
  }

  // ── Grafico ──────────────────────────────────────────────────────────

  // Grafico: viene inizializzato solo se la libreria Chart.js è disponibile.
  let chart = null;

  function createChartInstance() {
    const canvas = document.getElementById("grafico");
    if (!canvas) return null;
    const ctx = canvas.getContext("2d");
    return new Chart(ctx, {
      type: "bar",
      data: {
        labels: [],
        datasets: [
          {
            label: "Numero annulli",
            data: [],
            backgroundColor: "rgba(54,162,235,0.6)",
            borderColor: "rgba(54,162,235,1)",
            borderWidth: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { title: { display: true, text: "Anno" } },
          y: {
            title: { display: true, text: "Numero di annulli" },
            beginAtZero: true,
            ticks: {
              stepSize: 1,
              callback: function (value) {
                return Math.floor(value);
              },
            },
          },
        },
      },
    });
  }

  function aggiornaGrafico(records) {
    // Se chart non esiste, non fare nulla
    if (!chart) return;
    const conteggio = {};
    records.forEach((r) => {
      const y = r && r.Anno !== undefined && r.Anno !== null ? r.Anno : null;
      if (y !== null) {
        const key = String(y);
        conteggio[key] = (conteggio[key] || 0) + 1;
      }
    });
    const anni = Object.keys(conteggio).sort((a, b) => Number(a) - Number(b));
    const valori = anni.map((a) => conteggio[a]);
    chart.data.labels = anni;
    chart.data.datasets[0].data = valori;
    chart.update();
  }

  // Controllo consenso e comportamento placeholder
  function ensureChartAvailability() {
    const wrapper = document.getElementById('graficoWrapper');
    function showPlaceholder() {
      if (!wrapper) return;
      wrapper.innerHTML = '<div class="third-party-placeholder">Servizio di terze parti: accetta l\'uso di cookie per attivarlo. <button id="acceptChartBtn">Accetta</button></div>';
      const btn = document.getElementById('acceptChartBtn');
      if (btn) btn.addEventListener('click', function(){
        try { localStorage.setItem('cookie_consent_status','accepted'); } catch(e){}
        loadScript(
          'https://cdn.jsdelivr.net/npm/chart.js@4.4.8/dist/chart.umd.min.js',
          function(){
            chart = createChartInstance();
            aggiornaGrafico(data);
          },
          'sha384-T/4KgSWuZEPozpPz7rnnp/5lDSnpY1VPJCojf1S81uTHS1E38qgLfMgVsAeRCWc4',
        );
      });
    }

    try {
      const consent = localStorage.getItem('cookie_consent_status');
      if (consent === 'accepted' && typeof Chart !== 'undefined') {
        chart = createChartInstance();
      } else if (consent === 'accepted' && typeof Chart === 'undefined') {
        // load Chart.js then create
        loadScript(
          'https://cdn.jsdelivr.net/npm/chart.js@4.4.8/dist/chart.umd.min.js',
          function(){
            chart = createChartInstance();
          },
          'sha384-T/4KgSWuZEPozpPz7rnnp/5lDSnpY1VPJCojf1S81uTHS1E38qgLfMgVsAeRCWc4',
        );
      } else {
        // no consent -> show placeholder
        showPlaceholder();
      }
    } catch(e) {
      showPlaceholder();
    }
  }

  // Utility per caricare script dinamicamente
  function loadScript(src, cb, integrity) {
    const s = document.createElement('script');
    s.src = src;
    s.integrity = integrity;
    s.crossOrigin = 'anonymous';
    s.onload = cb || function(){};
    s.onerror = function(){ console.error('Failed to load script', src); };
    document.body.appendChild(s);
  }

  // Avvia controllo disponibilità chart
  ensureChartAvailability();

  // ── Eventi globali ───────────────────────────────────────────────────

  // maxRecords e vistaSelezionata listeners già registrati sopra (con reset currentPage)
  document
    .getElementById("schemaCatalogazione")
    ?.addEventListener("change", () =>
      aggiornaVisualizzazione(filtraDati(data)),
    );

  document
    .getElementById("mobileFilterToggle")
    .addEventListener("click", toggleMobileFilters);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") chiudiLightbox();
    if (e.key === "ArrowLeft") window.prevImage();
    if (e.key === "ArrowRight") window.nextImage();
  });
})();
