use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
pub(crate) enum Locale {
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[default]
    #[serde(rename = "en")]
    En,
}

impl Locale {
    pub(crate) fn text(self, en: &'static str, zh_cn: &'static str) -> &'static str {
        match self {
            Self::En => en,
            Self::ZhCn => zh_cn,
        }
    }
}

macro_rules! message {
    ($locale:expr, $english:literal, $chinese:literal $(, $argument:expr)* $(,)?) => {
        match $locale {
            $crate::locale::Locale::En => format!($english $(, $argument)*),
            $crate::locale::Locale::ZhCn => format!($chinese $(, $argument)*),
        }
    };
}

pub(crate) use message;
