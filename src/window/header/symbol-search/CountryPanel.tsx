/*
 * Economy tab: the countries panel over the symbol search (Back returns to the list).
 */
import { For, Show } from "solid-js";
import { flagUrl } from "../../../data/country-flags";
import { econCountry, setEconCountry, type SymbolSearch } from "./search-model";
import { IconSvg } from "../../../components/Icon";

export function CountryPanel(props: { s: SymbolSearch; onClose: () => void; onPicked: () => void }) {
  const s = props.s;
  const pickCountry = (code: string | null) => {
    setEconCountry(code);
    s.setCountryPanel(false);
    props.onPicked();
  };
  return (
    <Show when={s.countryPanel()}>
      <div class="symbol-search-country-panel" data-name="economy-countries">
        <header class="symbol-search-header symbol-search-panel-header">
          <button type="button" aria-label="Back" class="symbol-search-close symbol-search-back" onClick={() => s.setCountryPanel(false)}>
            <IconSvg name="ui-caret-left-18" />
          </button>
          <span class="symbol-search-title">Sources</span>
          <button type="button" aria-label="Close menu" class="symbol-search-close" onClick={() => props.onClose()}>
            <IconSvg name="ui-x-18-16" />
          </button>
        </header>
        <div class="symbol-search-panel-search">
          <IconSvg name="ui-search-28" class="symbol-search-panel-search-icon" />
          <input
            ref={(el) => queueMicrotask(() => el.focus())}
            type="search"
            class="symbol-search-panel-input"
            placeholder="Search"
            value={s.countryQuery()}
            onInput={(e) => s.setCountryQuery(e.currentTarget.value)}
            autocomplete="off"
            spellcheck={false}
          />
        </div>
        <div class="symbol-search-panel-list">
          <Show when={!s.countryQuery().trim()}>
            <div class="symbol-search-panel-grid">
              <button type="button" class={"symbol-search-panel-item" + (!econCountry() ? " selected" : "")} onClick={() => pickCountry(null)}>
                <IconSvg name="ui-globe-24" class="symbol-search-panel-icon" />
                <span>All countries</span>
              </button>
            </div>
          </Show>
          <For each={s.countryRegions()}>
            {(r) => (
              <>
                <div class="symbol-search-panel-group">{r.title}</div>
                <div class="symbol-search-panel-grid">
                  <For each={r.countries}>
                    {(c) => (
                      <button type="button" class={"symbol-search-panel-item" + (econCountry() === c.code ? " selected" : "")} onClick={() => pickCountry(c.code)}>
                        <span class="symbol-search-panel-flag" aria-hidden="true">
                          <Show when={flagUrl(c.code)}>{(src) => <img src={src()} alt="" />}</Show>
                        </span>
                        <span>{c.name}</span>
                      </button>
                    )}
                  </For>
                </div>
              </>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}
