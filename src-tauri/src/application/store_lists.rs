//! The Store's three added lists (D64). "Free right now" is Epic's public free-games promotions (the
//! ones running now with their end time, and the next ones with their start) plus Steam's free-to-keep
//! giveaways when its own search page shows any. "Co-op" and "RPG" are Steam's store search filtered by
//! the matching Steam tag, in the same country as every other Steam call.
//!
//! These are public pages the store websites use themselves, not documented interfaces. Every address
//! is built here from constants and the PC's two-letter country; nothing else about the person is
//! sent. An answer that does not look like what is expected is no answer at all: the service keeps the
//! last list and the page says "This list isn't available right now". A game only ever leads to its
//! store's own page; SHADOW HUB never claims, buys or downloads.

use super::store_service::{
    clean_title, valid_id, Browse, FeedItem, FreeOffer, StorePrice, MAX_ITEMS,
};
use crate::persistence::metadata_snapshot::validate_artwork_url;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// How many games a list asks for: 36 fills whole rows of 2, 3, 4, 6 and 12.
const LIST_COUNT: usize = 36;

/// Steam's own tag numbers: its tag list names 122 "RPG" and 1685 "Co-op".
pub const TAG_RPG: u32 = 122;
pub const TAG_COOP: u32 = 1685;

/// Epic's free-games promotions, the feed its own store page reads. A few games are not offered in
/// every country, so it carries the PC's country (US when it cannot be read).
pub fn epic_free_url(country: Option<&str>) -> Option<reqwest::Url> {
    let country = country.unwrap_or("US");
    let mut url = reqwest::Url::parse(
        "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions",
    )
    .ok()?;
    url.query_pairs_mut()
        .append_pair("locale", "en-US")
        .append_pair("country", country)
        .append_pair("allowCountries", country);
    Some(url)
}

/// Steam's own search page as JSON (`infinite` wraps the result rows in `results_html`). Games only:
/// no add-ons, soundtracks or cosmetic packs. With no readable country Steam decides by connection,
/// as it does for the featured lists.
fn search_results(country: Option<&str>) -> Option<reqwest::Url> {
    let mut url = reqwest::Url::parse("https://store.steampowered.com/search/results/").ok()?;
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair("query", "")
            .append_pair("start", "0")
            .append_pair("count", &LIST_COUNT.to_string())
            .append_pair("infinite", "1")
            .append_pair("l", "english")
            .append_pair("category1", "998");
        if let Some(country) = country {
            query.append_pair("cc", country);
        }
    }
    Some(url)
}

/// The best sellers of one Steam tag.
pub fn tag_url(tag: u32, country: Option<&str>) -> Option<reqwest::Url> {
    let mut url = search_results(country)?;
    url.query_pairs_mut()
        .append_pair("filter", "topsellers")
        .append_pair("tags", &tag.to_string());
    Some(url)
}

/// The four Steam lists (popular, new, coming soon, on sale) as Steam's own search shows them: games
/// only (no hardware, soundtracks or add-ons), a whole page of them. The featured page has ten at most.
pub fn list_url(list: Browse, country: Option<&str>) -> Option<reqwest::Url> {
    let mut url = search_results(country)?;
    {
        let mut query = url.query_pairs_mut();
        match list {
            Browse::Popular => query.append_pair("filter", "topsellers"),
            Browse::New => query.append_pair("filter", "newreleases"),
            Browse::Soon => query.append_pair("filter", "comingsoon"),
            Browse::Sale => query
                .append_pair("specials", "1")
                .append_pair("filter", "topsellers"),
            _ => return None,
        };
    }
    Some(url)
}

/// Games that are on special and free: the 100% promotions.
pub fn giveaway_url(country: Option<&str>) -> Option<reqwest::Url> {
    let mut url = search_results(country)?;
    url.query_pairs_mut()
        .append_pair("specials", "1")
        .append_pair("maxprice", "free");
    Some(url)
}

fn month_days(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        _ => 28,
    }
}

/// Epic writes its times as `2026-12-10T16:00:00.000Z`, always UTC. Anything else is no time.
pub fn parse_utc_ms(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    if bytes.len() < 20 || !text.is_ascii() || bytes[bytes.len() - 1] != b'Z' {
        return None;
    }
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }
    let number = |from: usize, to: usize| -> Option<i64> {
        let part = text.get(from..to)?;
        part.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| part.parse().ok())
            .flatten()
    };
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    if !(1..=12).contains(&month)
        || day < 1
        || day > month_days(year, month)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    let fraction = &text[19..text.len() - 1];
    let millis = if fraction.is_empty() {
        0
    } else {
        let digits = fraction.strip_prefix('.')?;
        if digits.is_empty() || digits.len() > 9 || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        format!("{digits:0<3}")[..3].parse::<i64>().ok()?
    };
    // Days since 1970 for a date of the Gregorian calendar (March-based years, 400-year eras).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let year_of_era = y - era * 400;
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = era * 146_097 + day_of_era - 719_468;
    Some((((days * 24 + hour) * 60 + minute) * 60 + second) * 1000 + millis)
}

/// An Epic page slug ("strange-antiquities-e37660", or Epic's older "name/home"): lower-case words,
/// digits and hyphens, with at least one letter. Anything else is not a page the app will open.
pub fn page_slug(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let slug = raw.strip_suffix("/home").unwrap_or(raw);
    let valid = (1..=120).contains(&slug.len())
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && slug.bytes().any(|b| b.is_ascii_lowercase());
    valid.then(|| slug.to_owned())
}

/// The slug of the game's own page: the mapping Epic's store uses, else its product slug.
fn epic_page_slug(element: &Value) -> Option<String> {
    let from_mappings = |list: Option<&Value>| {
        list.and_then(Value::as_array)?.iter().find_map(|mapping| {
            if mapping.get("pageType").and_then(Value::as_str) != Some("productHome") {
                return None;
            }
            mapping
                .get("pageSlug")
                .and_then(Value::as_str)
                .and_then(page_slug)
        })
    };
    from_mappings(element.get("offerMappings"))
        .or_else(|| from_mappings(element.get("catalogNs").and_then(|c| c.get("mappings"))))
        .or_else(|| {
            element
                .get("productSlug")
                .and_then(Value::as_str)
                .and_then(page_slug)
        })
}

/// One of Epic's pictures by kind, only when it is on a host the app's checked image fetch allows.
fn epic_picture(images: &[Value], kinds: &[&str]) -> Option<String> {
    kinds.iter().find_map(|kind| {
        images.iter().find_map(|image| {
            if image.get("type").and_then(Value::as_str) != Some(*kind) {
                return None;
            }
            let url = image.get("url").and_then(Value::as_str)?;
            validate_artwork_url(url).ok()?;
            Some(url.to_owned())
        })
    })
}

/// The 100% window of one of Epic's promotion groups (the earliest to end). Epic writes the share
/// still paid: 0 is free, 20 is 80% off. A window without both its times is not one.
fn free_window(groups: Option<&Value>, upcoming: bool) -> Option<FreeOffer> {
    let mut best: Option<FreeOffer> = None;
    let windows = groups?
        .as_array()?
        .iter()
        .filter_map(|group| group.get("promotionalOffers").and_then(Value::as_array))
        .flatten();
    for window in windows {
        let Some(setting) = window.get("discountSetting") else {
            continue;
        };
        let free = setting.get("discountType").and_then(Value::as_str) == Some("PERCENTAGE")
            && setting.get("discountPercentage").and_then(Value::as_f64) == Some(0.0);
        let starts = window
            .get("startDate")
            .and_then(Value::as_str)
            .and_then(parse_utc_ms);
        let ends = window
            .get("endDate")
            .and_then(Value::as_str)
            .and_then(parse_utc_ms);
        let (true, Some(starts), Some(ends)) = (free, starts, ends) else {
            continue;
        };
        if ends <= starts {
            continue;
        }
        if best.is_none_or(|b| ends < b.ends_at.unwrap_or(i64::MAX)) {
            best = Some(FreeOffer {
                upcoming,
                starts_at: Some(starts),
                ends_at: Some(ends),
            });
        }
    }
    best
}

/// A game Epic gives away: a real price that a promotion takes to nothing (a free-to-play game has
/// no price to take), with a page of its own to claim it on.
fn epic_item(element: &Value) -> Option<FeedItem> {
    if !matches!(
        element.get("offerType").and_then(Value::as_str),
        Some("BASE_GAME" | "EDITION" | "BUNDLE")
    ) {
        return None;
    }
    if element
        .get("status")
        .and_then(Value::as_str)
        .is_some_and(|status| status != "ACTIVE")
        || element.get("isCodeRedemptionOnly").and_then(Value::as_bool) == Some(true)
    {
        return None;
    }
    let total = element.get("price")?.get("totalPrice")?;
    if total.get("originalPrice").and_then(Value::as_i64)? <= 0 {
        return None;
    }
    let promotions = element.get("promotions")?;
    // A promotion that is on must really have taken the price to nothing.
    let current = free_window(promotions.get("promotionalOffers"), false)
        .filter(|_| total.get("discountPrice").and_then(Value::as_i64) == Some(0));
    let free =
        current.or_else(|| free_window(promotions.get("upcomingPromotionalOffers"), true))?;
    let images = element
        .get("keyImages")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    Some(FeedItem {
        store: "epic",
        external_id: epic_page_slug(element)?,
        title: clean_title(element.get("title")?.as_str()?)?,
        price: None,
        coming_soon: false,
        header: epic_picture(images, &["OfferImageWide", "DieselStoreFrontWide"]),
        cover: epic_picture(
            images,
            &["OfferImageTall", "Thumbnail", "DieselStoreFrontTall"],
        ),
        free: Some(free),
    })
}

/// Epic's free-games promotions. `None` when the answer is not what the feed looks like (the list is
/// kept); an empty list is a real answer (nothing is free right now).
pub fn parse_epic_free(value: &Value) -> Option<Vec<FeedItem>> {
    let elements = value
        .get("data")?
        .get("Catalog")?
        .get("searchStore")?
        .get("elements")?
        .as_array()?;
    let mut seen = HashSet::new();
    let mut items: Vec<FeedItem> = elements
        .iter()
        .filter_map(epic_item)
        .filter(|item| seen.insert(item.external_id.clone()))
        .collect();
    order_free(&mut items);
    items.truncate(MAX_ITEMS);
    Some(items)
}

/// Free now first (the one ending soonest first), then the next ones (the one starting soonest first).
pub fn order_free(items: &mut [FeedItem]) {
    items.sort_by_key(|item| match item.free {
        Some(FreeOffer {
            upcoming: false,
            ends_at,
            ..
        }) => (0_u8, ends_at.unwrap_or(i64::MAX)),
        Some(FreeOffer {
            upcoming: true,
            starts_at,
            ..
        }) => (1, starts_at.unwrap_or(i64::MAX)),
        None => (2, i64::MAX),
    });
}

/// The list as of `now`: a promotion that has ended is gone and one that has begun is on. A kept list
/// (nothing is asked while a game runs, or the store did not answer) can be older than its promotions.
pub fn current_free(items: Vec<FeedItem>, now: i64) -> Vec<FeedItem> {
    let mut items: Vec<FeedItem> = items
        .into_iter()
        .filter_map(|mut item| {
            if let Some(free) = item.free.as_mut() {
                if free.ends_at.is_some_and(|end| end <= now) {
                    return None;
                }
                if free.upcoming && free.starts_at.is_some_and(|start| start <= now) {
                    free.upcoming = false;
                }
            }
            Some(item)
        })
        .collect();
    order_free(&mut items);
    items
}

/// One game of Steam's search page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SearchRow {
    pub id: String,
    pub title: String,
    /// What the page says the game costs now, in minor units: 0 is free. None when it shows no price.
    pub price_final: Option<i64>,
    /// The discount the page shows, 0 to 100.
    pub discount: u8,
    /// The page shows its price as "Free": a free-to-play game. Its `price_final` is not the game's
    /// (Counter-Strike 2 carries its paid upgrade's price), so it is never trusted for such a game.
    pub free_to_play: bool,
}

impl SearchRow {
    /// The page gives no currency and no original price, so a game that costs something (or is
    /// discounted) is priced from `appdetails`; a free game needs none.
    pub fn needs_price(&self) -> bool {
        !self.free_to_play && (self.price_final.is_some_and(|price| price > 0) || self.discount > 0)
    }

    /// A free-to-play game: a price of nothing, and never a giveaway.
    pub fn costs_nothing(&self) -> bool {
        self.free_to_play || (self.price_final == Some(0) && self.discount == 0)
    }

    /// A real giveaway: on special at 100% and free now. "Free to play" is a price, not a promotion.
    pub fn is_giveaway(&self) -> bool {
        !self.free_to_play && self.price_final == Some(0) && self.discount == 100
    }
}

/// The value of one HTML attribute (`name="value"`), found only as a whole attribute name.
fn attribute<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    let needle = format!("{name}=\"");
    let mut from = 0;
    while let Some(found) = text[from..].find(&needle) {
        let start = from + found;
        let whole = text[..start]
            .chars()
            .next_back()
            .is_none_or(char::is_whitespace);
        if whole {
            return text[start + needle.len()..]
                .split_once('"')
                .map(|(value, _)| value);
        }
        from = start + needle.len();
    }
    None
}

/// Text from a page, with the few character references Steam's titles use turned back into characters.
pub(crate) fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        let decoded = tail.find(';').filter(|end| *end <= 10).and_then(|end| {
            let name = &tail[1..end];
            let character = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                "reg" => Some('\u{ae}'),
                "trade" => Some('\u{2122}'),
                _ => name
                    .strip_prefix('#')
                    .and_then(|number| match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok(),
                        None => number.parse().ok(),
                    })
                    .and_then(char::from_u32),
            };
            character.map(|c| (c, end + 1))
        });
        match decoded {
            Some((character, used)) => {
                out.push(character);
                rest = &tail[used..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The games of Steam's search page (`success` and `results_html`). `None` when the answer is not a
/// search page at all (the list is kept); a page with no games is a real, empty answer.
pub fn parse_search_rows(value: &Value) -> Option<Vec<SearchRow>> {
    if value.get("success").and_then(Value::as_i64) != Some(1) {
        return None;
    }
    let html = value.get("results_html")?.as_str()?;
    let mut seen = HashSet::new();
    let mut rows = Vec::new();
    // Each game is one link to its own store page; bundles and packages are other links and are skipped.
    for chunk in html
        .split("<a href=\"https://store.steampowered.com/app/")
        .skip(1)
    {
        let row = chunk.split("</a>").next().unwrap_or(chunk);
        let Some(id) = row.split('/').next().filter(|id| valid_id(id)) else {
            continue;
        };
        let Some(title) = row
            .split_once("<span class=\"title\">")
            .and_then(|(_, tail)| tail.split_once("</span>"))
            .and_then(|(title, _)| clean_title(&decode_entities(title)))
        else {
            continue;
        };
        let price_block = row
            .split_once("search_price_discount_combined")
            .map(|(_, tail)| tail);
        let price_final = price_block
            .and_then(|tail| attribute(tail, "data-price-final"))
            .and_then(|price| price.parse::<i64>().ok())
            .filter(|price| (0..=100_000_000).contains(price));
        let discount = price_block
            .and_then(|tail| attribute(tail, "data-discount"))
            .and_then(|discount| discount.parse::<u8>().ok())
            .filter(|discount| *discount <= 100)
            .unwrap_or(0);
        let free_to_play = row.contains("class=\"discount_final_price free\"");
        if seen.insert(id.to_owned()) {
            rows.push(SearchRow {
                id: id.to_owned(),
                title,
                price_final,
                discount,
                free_to_play,
            });
        }
    }
    Some(rows)
}

fn steam_item(row: SearchRow, price: Option<StorePrice>, free: Option<FreeOffer>) -> FeedItem {
    FeedItem {
        store: "steam",
        external_id: row.id,
        title: row.title,
        price,
        coming_soon: false,
        header: None,
        cover: None,
        free,
    }
}

/// The games of a tag's search page, with the prices Steam shares for them. A free game is a price of
/// nothing (the page says "Free to play"); a game whose price could not be had has none.
pub fn tag_items(rows: Vec<SearchRow>, prices: &HashMap<String, StorePrice>) -> Vec<FeedItem> {
    search_items(rows, prices, false)
}

/// The games of a list's search page. `coming_soon` games are not for sale yet: no price, never "free".
pub fn search_items(
    rows: Vec<SearchRow>,
    prices: &HashMap<String, StorePrice>,
    coming_soon: bool,
) -> Vec<FeedItem> {
    let currency = prices
        .values()
        .next()
        .map_or_else(|| "USD".to_owned(), |price| price.currency.clone());
    rows.into_iter()
        .take(MAX_ITEMS)
        .map(|row| {
            let price = if coming_soon {
                None
            } else if row.costs_nothing() {
                Some(StorePrice {
                    currency: currency.clone(),
                    initial: 0,
                    current: 0,
                    discount_percent: 0,
                })
            } else if row.price_final.is_some() {
                prices.get(&row.id).cloned()
            } else {
                None
            };
            let mut item = steam_item(row, price, None);
            item.coming_soon = coming_soon;
            item
        })
        .collect()
}

/// Steam's giveaways: only the games that are free now at a 100% discount.
pub fn giveaway_items(rows: Vec<SearchRow>, prices: &HashMap<String, StorePrice>) -> Vec<FeedItem> {
    rows.into_iter()
        .filter(SearchRow::is_giveaway)
        .take(MAX_ITEMS)
        .map(|row| {
            let price = prices.get(&row.id).cloned();
            steam_item(
                row,
                price,
                Some(FreeOffer {
                    upcoming: false,
                    starts_at: None,
                    ends_at: None,
                }),
            )
        })
        .collect()
}
