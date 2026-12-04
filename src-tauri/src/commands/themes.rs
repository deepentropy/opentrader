/*
 * The Themes screen's data: the business groups of the listed companies and
 * one company in full. The bodies are shared with the web server
 * (`opentrader_core::commands`); the gateway answers both whatever feeds the
 * charts, so a data plugin does not come into it.
 */
use opentrader_core::commands as core;
use opentrader_core::data::market_rest::{ThemeCompany, ThemesIndex};

/// The tree (category → tag → micro-tag), the weekly price themes and every
/// company's weights.
#[tauri::command]
#[specta::specta]
pub async fn get_themes_index() -> Result<ThemesIndex, String> {
    Ok(core::themes_index().await?)
}

/// One company: business lines, end markets, new products and the companies
/// whose prices move with its own. `ticker` as the index spells it.
#[tauri::command]
#[specta::specta]
pub async fn get_theme_company(ticker: String) -> Result<ThemeCompany, String> {
    Ok(core::theme_company(&ticker).await?)
}
