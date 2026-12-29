//! The plugin's settings: how it reaches the broker.
use crate::direct;
use std::collections::HashMap;
use std::path::PathBuf;

/// How the plugin reaches the broker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Connection {
    /// The socket API of IB Gateway / TWS at `host:port`.
    Gateway { host: String, port: u16 },
    /// The plugin logs in itself.
    Direct(direct::Login),
}

/// The plugin's settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub connection: Connection,
    pub client_id: i32,
}

impl Config {
    /// From `plugin.configure`'s text values; empty fields take the manifest's defaults. `data` is the plugin's data
    /// folder (where a direct login keeps its restart token).
    pub fn from_settings(s: &HashMap<String, String>, data: Option<PathBuf>) -> Result<Config, String> {
        let get = |k: &str, default: &str| s.get(k).map(|v| v.trim()).filter(|v| !v.is_empty()).unwrap_or(default).to_string();
        let client_id = get("clientId", "17");
        let client_id = client_id.parse().map_err(|_| format!("Client ID {client_id:?} is not a whole number"))?;
        let connection = match get("connection", "gateway").as_str() {
            "direct" => {
                let username = get("username", "");
                // The password is kept as typed: spaces may be part of it.
                let password = s.get("password").cloned().unwrap_or_default();
                if username.is_empty() || password.is_empty() {
                    return Err("Direct login: enter your username and password in the plugin's settings".into());
                }
                let live = get("account", "paper") == "live";
                Connection::Direct(direct::Login {
                    restart_token: data.map(|d| direct::restart_token_file(&d, &username, live)),
                    username,
                    password,
                    live,
                    server: get("server", direct::DEFAULT_SERVER),
                    typed_code: get("secondFactor", "phone") == "code",
                })
            }
            _ => {
                let port = get("port", "4002");
                Connection::Gateway {
                    host: get("host", "127.0.0.1"),
                    port: port.parse().map_err(|_| format!("Port {port:?} is not a port number"))?,
                }
            }
        };
        Ok(Config { connection, client_id })
    }

    /// What the plugin connects to, for the user's messages.
    pub fn target(&self) -> String {
        match &self.connection {
            Connection::Gateway { host, port } => format!("IB Gateway / TWS at {host}:{port}"),
            Connection::Direct(l) => format!("Interactive Brokers (direct {} login)", if l.live { "live" } else { "paper" }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_read_with_defaults() {
        let s: HashMap<String, String> = [("port", "7497"), ("clientId", " 3 "), ("host", "")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let c = Config::from_settings(&s, None).unwrap();
        assert_eq!(c, Config { connection: Connection::Gateway { host: "127.0.0.1".into(), port: 7497 }, client_id: 3 });
        assert_eq!(Config::from_settings(&HashMap::new(), None).unwrap().target(), "IB Gateway / TWS at 127.0.0.1:4002");
        let bad: HashMap<String, String> = [("clientId".to_string(), "x".to_string())].into();
        assert!(Config::from_settings(&bad, None).unwrap_err().contains("Client ID"));
    }

    #[test]
    fn direct_login_settings() {
        let settings = |pairs: &[(&str, &str)]| -> HashMap<String, String> { pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect() };
        let missing = Config::from_settings(&settings(&[("connection", "direct"), ("username", "jo")]), None);
        assert!(missing.unwrap_err().contains("password"));
        let s = settings(&[("connection", "direct"), ("username", " jo "), ("password", " p w "), ("account", "live"), ("secondFactor", "code")]);
        let c = Config::from_settings(&s, Some(PathBuf::from("data"))).unwrap();
        let Connection::Direct(login) = &c.connection else { panic!("not a direct login") };
        assert_eq!((login.username.as_str(), login.password.as_str(), login.live, login.typed_code), ("jo", " p w ", true, true));
        assert_eq!(login.server, direct::DEFAULT_SERVER);
        assert_eq!(login.restart_token.as_deref(), Some(direct::restart_token_file(std::path::Path::new("data"), "jo", true).as_path()));
        // Neither the password nor the username is in what the plugin says.
        assert_eq!(c.target(), "Interactive Brokers (direct live login)");
    }
}
