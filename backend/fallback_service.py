"""Built-in Taiwan sample scenarios and offline fallback analysis/conversation."""

from __future__ import annotations

import re
from typing import Any, Dict, List

from pypinyin import Style, pinyin

from .document_utils import PreparedDocument


def to_pinyin(text: str) -> str:
    """Convert Traditional Chinese text into clean tone-marked Pinyin."""
    if not text:
        return ""
    tokens = pinyin(text, style=Style.TONE, heteronym=False, errors="default")
    joined = " ".join(part[0] for part in tokens if part and part[0])
    # Convert fullwidth CJK punctuation to crisp Latin punctuation.
    punct_map = str.maketrans({
        "，": ", ",
        "。": ". ",
        "！": "! ",
        "？": "? ",
        "、": ", ",
        "；": "; ",
        "：": ": ",
        "「": "'",
        "」": "'",
    })
    joined = joined.translate(punct_map)
    joined = re.sub(r"\s+([,.?!;:])", r"\1", joined)
    joined = re.sub(r"\s+", " ", joined).strip()
    return joined


SAMPLE_SCENARIOS: List[Dict[str, Any]] = [
    {
        "id": "night-market",
        "title": "Taipei Night Market Menu",
        "short_desc": "Order braised pork rice, oyster omelet, and customize spice levels.",
        "icon": "utensils",
        "tag": "Food & Dining",
        "source_label": "Sample · Raohe Street Night Market Menu",
        "scene_summary": "A bustling Taipei night market stall menu featuring classic Taiwanese snacks like braised pork rice (滷肉飯), oyster omelet (蚵仔煎), pepper buns (胡椒餅), and bubble milk tea (珍珠奶茶).",
        "extracted_preview": "滷肉飯 NT$45 · 蚵仔煎 NT$80 · 鹽酥雞 NT$65 · 大腸麵線 NT$55 · 珍珠奶茶 NT$60 · 內用 / 外帶 · 加辣 / 不要香菜",
        "partner_name": "Boss Lin (林老闆)",
        "partner_role": "Friendly night market stall vendor",
        "opening_turn": {
            "traditional": "歡迎光臨！請問今天要吃點什麼？內用還是外帶呢？",
            "pinyin": "Huānyíng guānglín! Qǐngwèn jīntiān yào chī diǎn shénme? Nèiyòng háishi wàidài ne?",
            "english": "Welcome! What would you like to eat today? For here or to go?",
            "coaching_tip": "In Taiwan, vendors almost always ask 「內用還是外帶？」 (for here or to go?) rather than 「堂食還是打包？」.",
        },
        "key_vocabulary": [
            {"traditional": "滷肉飯", "pinyin": "lǔròufàn", "english": "Braised pork rice"},
            {"traditional": "蚵仔煎", "pinyin": "ézǐjiān", "english": "Oyster omelet"},
            {"traditional": "外帶", "pinyin": "wàidài", "english": "Takeout / to go"},
            {"traditional": "香菜", "pinyin": "xiāngcài", "english": "Cilantro / coriander"},
            {"traditional": "加辣", "pinyin": "jiālà", "english": "Add spice / chili"},
        ],
        "sentences": [
            {
                "traditional": "不好意思，我要一份滷肉飯跟一碗麵線。",
                "pinyin": "Bù hǎoyìsi, wǒ yào yí fèn lǔròufàn gēn yì wǎn miànxiàn.",
                "english": "Excuse me, I'd like one braised pork rice and a bowl of vermicelli.",
                "category": "Ordering",
                "level": "Beginner",
                "note": "「不好意思」 (bù hǎoyìsi) is the go-to polite opener in Taiwan to get a clerk's attention.",
            },
            {
                "traditional": "請問這個可以不要加香菜嗎？",
                "pinyin": "Qǐngwèn zhège kěyǐ búyào jiā xiāngcài ma?",
                "english": "Excuse me, could you leave out the cilantro on this?",
                "category": "Customizing",
                "level": "Beginner",
                "note": "Essential night market phrase! Swap 「香菜」 for 「蔥」 (scallions) or 「蒜泥」 (garlic paste).",
            },
            {
                "traditional": "老闆，幫我做小辣就好，謝謝！",
                "pinyin": "Lǎobǎn, bāng wǒ zuò xiǎolà jiù hǎo, xièxie!",
                "english": "Boss, just make it mildly spicy for me, thanks!",
                "category": "Customizing",
                "level": "Everyday",
                "note": "Taiwanese spice scale: 微辣 (tiny), 小辣 (mild), 中辣 (medium), 大辣 (hot).",
            },
            {
                "traditional": "我要外帶，請問有附筷子跟湯匙嗎？",
                "pinyin": "Wǒ yào wàidài, qǐngwèn yǒu fù kuàizi gēn tāngchí ma?",
                "english": "I'll take it to go—does it come with chopsticks and a spoon?",
                "category": "Takeout",
                "level": "Everyday",
                "note": "Many stalls charge NT$1–2 for a plastic bag (袋子), so bring your own if you have one.",
            },
            {
                "traditional": "請問現在要等多久呢？",
                "pinyin": "Qǐngwèn xiànzài yào děng duōjiǔ ne?",
                "english": "Excuse me, how long is the wait right now?",
                "category": "Small Talk",
                "level": "Beginner",
                "note": "Adding 「呢」 softens the question so it sounds warm and conversational.",
            },
            {
                "traditional": "這份蚵仔煎超好吃的，你們開到幾點？",
                "pinyin": "Zhè fèn ézǐjiān chāo hǎochī de, nǐmen kāi dào jǐ diǎn?",
                "english": "This oyster omelet is super delicious! What time are you open until?",
                "category": "Small Talk",
                "level": "Local",
                "note": "「超…的」 (super …) is classic everyday Taiwanese Mandarin enthusiasm.",
            },
            {
                "traditional": "可以刷載具或是用悠遊卡嗎？",
                "pinyin": "Kěyǐ shuā zàijù huòshì yòng Yōuyóukǎ ma?",
                "english": "Can I scan a receipt barcode or pay with EasyCard?",
                "category": "Payment",
                "level": "Local",
                "note": "Most Taiwan stores use digital receipt barcodes (載具) for the national receipt lottery!",
            },
            {
                "traditional": "這樣總共多少錢？我拿零錢給你。",
                "pinyin": "Zhèyàng zǒnggòng duōshao qián? Wǒ ná língqián gěi nǐ.",
                "english": "How much is that altogether? Let me give you small change.",
                "category": "Payment",
                "level": "Everyday",
                "note": "Night market vendors really appreciate small bills (百元鈔) and coins (零錢).",
            },
        ],
    },
    {
        "id": "bubble-tea",
        "title": "Bubble Tea Shop Order",
        "short_desc": "Master sugar levels, ice levels, and chewy toppings like a local.",
        "icon": "cup",
        "tag": "Drinks & Café",
        "source_label": "Sample · Hand-Shaken Tea Shop Board",
        "scene_summary": "A Taiwanese hand-shaken drink shop menu listing Oolong milk tea, black tea latte, fruit teas, sweetness tiers (全糖 to 無糖), ice levels (正常冰 to 去冰), and toppings (珍珠, 粉粿, 椰果).",
        "extracted_preview": "珍珠奶茶 M/L · 四季春茶 · 黑糖鮮奶 · 甜度：正常/少糖/半糖/微糖/無糖 · 冰塊：正常/少冰/微冰/去冰/溫熱",
        "partner_name": "Xiao-Ting (小婷)",
        "partner_role": "Cheerful Taipei tea shop barista",
        "opening_turn": {
            "traditional": "哈囉！請問今天想喝什麼呢？甜度冰塊怎麼調整？",
            "pinyin": "Hāluō! Qǐngwèn jīntiān xiǎng hē shénme ne? Tiándù bīngkuài zěnme tiáozhěng?",
            "english": "Hello! What would you like to drink today? How would you like the sweetness and ice?",
            "coaching_tip": "Taiwanese locals often compress their order into one rhythm: 「一杯大杯珍珠奶茶，微糖微冰！」",
        },
        "key_vocabulary": [
            {"traditional": "微糖", "pinyin": "wéitáng", "english": "30% sugar (light sweet)"},
            {"traditional": "去冰", "pinyin": "qùbīng", "english": "No ice"},
            {"traditional": "半糖", "pinyin": "bàntáng", "english": "50% sugar"},
            {"traditional": "珍珠", "pinyin": "zhēnzhū", "english": "Tapioca pearls (boba)"},
            {"traditional": "載具", "pinyin": "zàijù", "english": "Mobile receipt carrier"},
        ],
        "sentences": [
            {
                "traditional": "我要一杯大杯四季春茶，無糖去冰。",
                "pinyin": "Wǒ yào yì bēi dàbēi sìjìchūn chá, wútáng qùbīng.",
                "english": "I'd like a large Four Seasons Oolong tea, unsweetened with no ice.",
                "category": "Ordering",
                "level": "Beginner",
                "note": "Size → Drink → Sugar → Ice is the exact local order sequence.",
            },
            {
                "traditional": "麻煩幫我把珍珠換成椰果，可以嗎？",
                "pinyin": "Máfan bāng wǒ bǎ zhēnzhū huànchéng yēguǒ, kěyǐ ma?",
                "english": "Could you please swap the boba pearls for coconut jelly?",
                "category": "Customizing",
                "level": "Everyday",
                "note": "「麻煩」 (sorry to bother / please) sounds naturally polite in Taiwan.",
            },
            {
                "traditional": "你們的招牌飲料是哪一杯呀？",
                "pinyin": "Nǐmen de zhāopái yǐnliào shì nǎ yì bēi ya?",
                "english": "Which drink is your signature recommendation?",
                "category": "Recommendations",
                "level": "Everyday",
                "note": "Softening 「啊」 to 「呀」 after a vowel keeps the tone friendly.",
            },
            {
                "traditional": "請問微糖會不會太甜？",
                "pinyin": "Qǐngwèn wéitáng huì bú huì tài tián?",
                "english": "Excuse me, will light sugar (30%) be too sweet?",
                "category": "Customizing",
                "level": "Beginner",
                "note": "Tip: Pearl/boba drinks are already sweetened in the syrup, so many locals pick 無糖 or 一分糖!",
            },
            {
                "traditional": "我有自備環保杯，可以折五塊嗎？",
                "pinyin": "Wǒ yǒu zìbèi huánbǎobēi, kěyǐ zhé wǔ kuài ma?",
                "english": "I brought my own reusable cup—can I get the NT$5 discount?",
                "category": "Sustainability",
                "level": "Local",
                "note": "In Taiwan, chain drink shops give a NT$5 discount for bringing your own cup.",
            },
            {
                "traditional": "不用袋子，我直接拿著走就好，謝謝！",
                "pinyin": "Búyòng dàizi, wǒ zhíjiē názhe zǒu jiù hǎo, xièxie!",
                "english": "No bag needed, I'll just carry it—thank you!",
                "category": "Checkout",
                "level": "Everyday",
                "note": "Super natural everyday reply at drink stands and bakeries.",
            },
            {
                "traditional": "不好意思，我的號碼好像過號了。",
                "pinyin": "Bù hǎoyìsi, wǒ de hào mǎ hǎoxiàng guòhào le.",
                "english": "Excuse me, I think my order number has already been called.",
                "category": "Pickup",
                "level": "Local",
                "note": "Useful during rush hour at busy tea shops!",
            },
            {
                "traditional": "發票幫我存載具，謝謝喔！",
                "pinyin": "Fāpiào bāng wǒ cún zàijù, xièxie ō!",
                "english": "Please save the receipt to my barcode carrier, thanks!",
                "category": "Checkout",
                "level": "Local",
                "note": "Adding 「喔」 (ō) at the end of 「謝謝喔」 sounds very warmly Taiwanese.",
            },
        ],
    },
    {
        "id": "mrt-station",
        "title": "Taipei MRT Station Sign",
        "short_desc": "Ask for exits, transfers, EasyCard top-ups, and nearby landmarks.",
        "icon": "train",
        "tag": "Transit & Directions",
        "source_label": "Sample · Taipei Main Station MRT Wayfinding",
        "scene_summary": "A Taipei MRT station directory showing Red Line (淡水信義線), Blue Line (板南線), exit numbers (出口 1–8), EasyCard top-up kiosks (加值機), and transfer signs.",
        "extracted_preview": "捷運台北車站 · 紅線 淡水信義線 · 藍線 板南線 · 往淡水 / 象山 · 出口 3 往台北101 · 悠遊卡加值 · 禁止飲食",
        "partner_name": "A-Jay (阿傑)",
        "partner_role": "Helpful Taipei MRT station staff",
        "opening_turn": {
            "traditional": "你好，需要幫忙嗎？請問你要去哪一站呢？",
            "pinyin": "Nǐ hǎo, xūyào bāngmáng ma? Qǐngwèn nǐ yào qù nǎ yí zhàn ne?",
            "english": "Hi there, need a hand? Which station are you heading to?",
            "coaching_tip": "Always say 「捷運」 (jiéyùn) for the MRT/metro in Taiwan instead of 「地鐵」.",
        },
        "key_vocabulary": [
            {"traditional": "捷運", "pinyin": "jiéyùn", "english": "MRT / metro (Taiwan term)"},
            {"traditional": "轉乘", "pinyin": "zhuǎnchéng", "english": "Transfer lines"},
            {"traditional": "出口", "pinyin": "chūkǒu", "english": "Exit"},
            {"traditional": "加值", "pinyin": "jiāzhí", "english": "Top up / add value"},
            {"traditional": "悠遊卡", "pinyin": "Yōuyóukǎ", "english": "EasyCard"},
        ],
        "sentences": [
            {
                "traditional": "不好意思，請問搭捷運去台北101要從哪個月台坐？",
                "pinyin": "Bù hǎoyìsi, qǐngwèn dā jiéyùn qù Táiběi 101 yào cóng nǎge yuètái zuò?",
                "english": "Excuse me, which platform should I take to get to Taipei 101 by MRT?",
                "category": "Directions",
                "level": "Everyday",
                "note": "In Taiwan, 「搭捷運」 (take the MRT) sounds more natural than 「坐地鐵」.",
            },
            {
                "traditional": "請問我要在這裡轉乘藍線嗎？",
                "pinyin": "Qǐngwèn wǒ yào zài zhèlǐ zhuǎnchéng Lánxiàn ma?",
                "english": "Excuse me, do I transfer to the Blue Line here?",
                "category": "Transfers",
                "level": "Beginner",
                "note": "Lines are commonly referred to by color: 紅線, 藍線, 綠線, 橘線, 棕線.",
            },
            {
                "traditional": "往象山方向的末班車是幾點呢？",
                "pinyin": "Wǎng Xiàngshān fāngxiàng de mòbānchē shì jǐ diǎn ne?",
                "english": "What time is the last train heading toward Xiangshan?",
                "category": "Schedule",
                "level": "Local",
                "note": "Most Taipei MRT lines run their last train around midnight.",
            },
            {
                "traditional": "請問悠遊卡加值機在哪裡？",
                "pinyin": "Qǐngwèn Yōuyóukǎ jiāzhíjī zài nǎlǐ?",
                "english": "Excuse me, where is the EasyCard top-up machine?",
                "category": "Tickets",
                "level": "Beginner",
                "note": "You can also top up EasyCards at any 7-ELEVEN or FamilyMart counter.",
            },
            {
                "traditional": "我要往三號出口走，有手扶梯嗎？",
                "pinyin": "Wǒ yào wǎng sān hào chūkǒu zǒu, yǒu shǒufútī ma?",
                "english": "I'm heading to Exit 3—is there an escalator?",
                "category": "Accessibility",
                "level": "Everyday",
                "note": "Taiwanese Mandarin uses 「手扶梯」 for escalator and 「電梯」 for elevator.",
            },
            {
                "traditional": "捷運裡面不能喝水或吃東西喔。",
                "pinyin": "Jiéyùn lǐmiàn bùnéng hēshuǐ huò chī dōngxi ō.",
                "english": "You aren't allowed to drink water or eat inside the MRT.",
                "category": "Rules",
                "level": "Beginner",
                "note": "Once you pass the yellow line at the ticket gates, even plain water is prohibited!",
            },
            {
                "traditional": "這班車會經過西門站嗎？",
                "pinyin": "Zhè bān chē huì jīngguò Xīmén zhàn ma?",
                "english": "Does this train pass through Ximen Station?",
                "category": "Directions",
                "level": "Everyday",
                "note": "Use the measure word 「班」 (bān) for scheduled trains and buses.",
            },
            {
                "traditional": "不好意思，借過一下，我要下車了！",
                "pinyin": "Bù hǎoyìsi, jièguò yíxià, wǒ yào xiàchē le!",
                "english": "Excuse me, coming through—I'm getting off here!",
                "category": "Etiquette",
                "level": "Beginner",
                "note": "「借過一下」 is the essential polite phrase in crowded trains and sidewalks.",
            },
        ],
    },
    {
        "id": "convenience-store",
        "title": "Taiwan 7-ELEVEN Counter",
        "short_desc": "Microwave bento boxes, pick up packages, grab iced coffee, and pay bills.",
        "icon": "store",
        "tag": "Daily Errands",
        "source_label": "Sample · Convenience Store Service Notice",
        "scene_summary": "A Taiwanese convenience store counter notice mentioning microwave heating (微波), parcel pickup (取貨), City Café coffee, ibon printing, and receipt carrier scanning.",
        "extracted_preview": "統一超商 · 便當微波 · 網購取貨 · 拿鐵咖啡 · 影印 / ibon · 需要袋子嗎 · 刷載具 · 會員累點",
        "partner_name": "Mei-Ling (美玲)",
        "partner_role": "Multitasking Taiwan convenience store clerk",
        "opening_turn": {
            "traditional": "您好！請問有會員嗎？便當需要幫您微波嗎？",
            "pinyin": "Nín hǎo! Qǐngwèn yǒu huìyuán ma? Biàndāng xūyào bāng nín wéibō ma?",
            "english": "Hello! Do you have a membership? Would you like me to microwave the bento for you?",
            "coaching_tip": "Taiwanese convenience store clerks ask rapid-fire polite questions (membership, heating, bag, receipt)—no need to rush!",
        },
        "key_vocabulary": [
            {"traditional": "微波", "pinyin": "wéibō", "english": "Microwave"},
            {"traditional": "取貨", "pinyin": "qǔhuò", "english": "Pick up a package"},
            {"traditional": "影印", "pinyin": "yǐngyìn", "english": "Photocopy / print"},
            {"traditional": "會員", "pinyin": "huìyuán", "english": "Store membership"},
            {"traditional": "拿鐵", "pinyin": "nátiě", "english": "Latte"},
        ],
        "sentences": [
            {
                "traditional": "麻煩幫我把這個便當微波一下，謝謝。",
                "pinyin": "Máfan bāng wǒ bǎ zhège biàndāng wéibō yíxià, xièxie.",
                "english": "Please help me microwave this bento box, thanks.",
                "category": "Food",
                "level": "Beginner",
                "note": "Clerks will usually put it straight in the microwave and hand it back with a mesh sling.",
            },
            {
                "traditional": "不好意思，我要取貨，手機末三碼是三八九。",
                "pinyin": "Bù hǎoyìsi, wǒ yào qǔhuò, shǒujī mò sān mǎ shì sān bā jiǔ.",
                "english": "Excuse me, I'm here to pick up a parcel—the last three digits of my phone are 3-8-9.",
                "category": "Errands",
                "level": "Local",
                "note": "Online shopping pickup at 7-ELEVEN/FamilyMart always asks for 「末三碼」 (last 3 digits).",
            },
            {
                "traditional": "我要一杯大冰拿，不用加糖。",
                "pinyin": "Wǒ yào yì bēi dà bīng ná, búyòng jiātáng.",
                "english": "I'd like a large iced latte, no sugar please.",
                "category": "Drinks",
                "level": "Local",
                "note": "「大冰拿」 is super-idiomatic shorthand for 大杯冰拿鐵!",
            },
            {
                "traditional": "沒有會員，也沒有要買袋子，謝謝。",
                "pinyin": "Méiyǒu huìyuán, yě méiyǒu yào mǎi dàizi, xièxie.",
                "english": "No membership, and I don't need to buy a bag, thanks.",
                "category": "Checkout",
                "level": "Everyday",
                "note": "Answers two classic rapid-fire checkout questions in one smooth breath.",
            },
            {
                "traditional": "請問這台機器可以印 PDF 檔案嗎？",
                "pinyin": "Qǐngwèn zhè tái jīqì kěyǐ yìn PDF dǎng'àn ma?",
                "english": "Excuse me, can this machine print PDF files?",
                "category": "Services",
                "level": "Everyday",
                "note": "Taiwanese convenience store kiosks (like ibon) support cloud upload and instant printing.",
            },
            {
                "traditional": "我可以把零錢捐出去嗎？",
                "pinyin": "Wǒ kěyǐ bǎ língqián juān chūqù ma?",
                "english": "Can I donate my spare change?",
                "category": "Everyday",
                "level": "Everyday",
                "note": "There is almost always a charity box right beside the cash register.",
            },
            {
                "traditional": "請問廁所在裡面嗎？可以借用一下嗎？",
                "pinyin": "Qǐngwèn cèsuǒ zài lǐmiàn ma? Kěyǐ jièyòng yíxià ma?",
                "english": "Excuse me, is the restroom inside? May I use it?",
                "category": "Polite Requests",
                "level": "Beginner",
                "note": "Not every small store has a customer restroom, so asking politely is always appreciated.",
            },
            {
                "traditional": "請問現在有買一送一的活動嗎？",
                "pinyin": "Qǐngwèn xiànzài yǒu mǎi yī sòng yī de huódòng ma?",
                "english": "Excuse me, is there a buy-one-get-one-free promotion right now?",
                "category": "Shopping",
                "level": "Local",
                "note": "Watch for 「買一送一」 and 「第二件六折」 (40% off second item) signs!",
            },
        ],
    },
]

SAMPLES_BY_ID: Dict[str, Dict[str, Any]] = {s["id"]: s for s in SAMPLE_SCENARIOS}


def list_samples() -> List[Dict[str, str]]:
    """Return lightweight metadata for sample scenarios shown on the home view."""
    return [
        {
            "id": s["id"],
            "title": s["title"],
            "short_desc": s["short_desc"],
            "icon": s["icon"],
            "tag": s["tag"],
        }
        for s in SAMPLE_SCENARIOS
    ]


def _normalize_level_label(level: str | None) -> str:
    """Map legacy level names to Easy / Medium / Difficult."""
    mapping = {
        "beginner": "Easy",
        "easy": "Easy",
        "everyday": "Medium",
        "medium": "Medium",
        "local": "Difficult",
        "difficult": "Difficult",
    }
    return mapping.get((level or "").strip().lower(), "Medium")


def _clean_key(text: str) -> str:
    """Normalize text for duplicate checking."""
    return re.sub(r"[\s，。？！、；：「」『』,.?!;:'\"()（）—…]+", "", (text or "")).lower()


def get_sample(sample_id: str) -> Dict[str, Any] | None:
    """Return full payload for a built-in sample scenario."""
    sample = SAMPLES_BY_ID.get(sample_id)
    if not sample:
        return None
    normalized_sentences = [
        {**s, "level": _normalize_level_label(s.get("level"))}
        for s in sample["sentences"]
    ]
    return {
        "mode": "sample",
        "scene_title": sample["title"],
        "source_label": sample["source_label"],
        "scene_summary": sample["scene_summary"],
        "extracted_preview": sample["extracted_preview"],
        "partner_name": sample["partner_name"],
        "partner_role": sample["partner_role"],
        "opening_turn": sample["opening_turn"],
        "key_vocabulary": sample["key_vocabulary"],
        "sentences": normalized_sentences,
    }


def _extract_chinese_terms(text: str, limit: int = 6) -> List[str]:
    """Pull distinct 2-to-4-character CJK terms from extracted PDF text."""
    if not text:
        return []
    matches = re.findall(r"[\u4e00-\u9fff]{2,4}", text)
    stop = {"可以", "我們", "你們", "這個", "那個", "什麼", "因為", "所以", "如果", "但是", "已經"}
    seen = set()
    result = []
    for term in matches:
        if term in stop or term in seen:
            continue
        seen.add(term)
        result.append(term)
        if len(result) >= limit:
            break
    return result


def analyze_document_offline(doc: PreparedDocument) -> Dict[str, Any]:
    """Generate a useful Taiwan Mandarin practice pack without an external API key."""
    text = doc.extracted_text.strip()
    terms = _extract_chinese_terms(text)

    if doc.kind == "pdf" and text:
        preview = text[:320] + ("…" if len(text) > 320 else "")
        summary = (
            f"Extracted text from {doc.filename} ({doc.page_count or 1} page(s)) in offline mode. "
            "Add a Gemini API key in Settings for full AI vision understanding and custom dialogue generation."
        )
    elif doc.kind == "pdf":
        preview = f"PDF document: {doc.filename} ({doc.page_count or 1} page(s)). No embedded text layer detected (likely scanned)."
        summary = (
            "This PDF appears to be scanned or image-based. Add a Gemini API key in Settings to read scanned pages "
            "automatically with multimodal AI Vision, or start practicing with the everyday phrases below."
        )
    else:
        dim = f"{doc.dimensions[0]}×{doc.dimensions[1]}" if doc.dimensions else "captured photo"
        preview = f"Photo ready: {doc.filename} ({dim})."
        summary = (
            f"Loaded {doc.filename} ({dim}) in offline mode. Add a Gemini API key in Settings so the AI can read "
            "all text, menus, and signs directly inside your photo."
        )

    vocab: List[Dict[str, str]] = []
    sentences: List[Dict[str, str]] = []

    if terms:
        for term in terms[:5]:
            vocab.append(
                {
                    "traditional": term,
                    "pinyin": to_pinyin(term),
                    "english": "Term found in document",
                }
            )
        t0 = terms[0]
        sentences.append(
            {
                "traditional": f"不好意思，請問「{t0}」是什麼意思呢？",
                "pinyin": to_pinyin(f"不好意思，請問「{t0}」是什麼意思呢？"),
                "english": f"Excuse me, what does '{t0}' mean?",
                "category": "Document Q&A",
                "level": "Beginner",
                "note": "Derived directly from a term extracted from your uploaded document.",
            }
        )
        if len(terms) > 1:
            t1 = terms[1]
            sentences.append(
                {
                    "traditional": f"你可以幫我解釋一下「{t1}」要怎麼用嗎？",
                    "pinyin": to_pinyin(f"你可以幫我解釋一下「{t1}」要怎麼用嗎？"),
                    "english": f"Could you explain how to use '{t1}' in everyday conversation?",
                    "category": "Document Q&A",
                    "level": "Everyday",
                    "note": "Great follow-up phrase when reading signs, brochures, or forms in Taiwan.",
                }
            )
    else:
        vocab = [
            {"traditional": "不好意思", "pinyin": "bù hǎoyìsi", "english": "Excuse me / sorry"},
            {"traditional": "請問", "pinyin": "qǐngwèn", "english": "May I ask…"},
            {"traditional": "說明", "pinyin": "shuōmíng", "english": "Explanation / instructions"},
            {"traditional": "確定", "pinyin": "quèdìng", "english": "Confirm / make sure"},
            {"traditional": "麻煩你", "pinyin": "máfan nǐ", "english": "Sorry to bother you / please"},
        ]

    base_sentences = [
        {
            "traditional": "不好意思，我可以請你幫忙看一下這張資料嗎？",
            "pinyin": "Bù hǎoyìsi, wǒ kěyǐ qǐng nǐ bāngmáng kàn yíxià zhè zhāng zīliào ma?",
            "english": "Excuse me, could I ask you to take a quick look at this document?",
            "category": "Asking for Help",
            "level": "Beginner",
            "note": "Polite, natural Taiwan phrasing using 「看一下」 (take a quick look).",
        },
        {
            "traditional": "不好意思，可以再說一次嗎？我剛才沒聽清楚。",
            "pinyin": "Bù hǎoyìsi, kěyǐ zài shuō yícì ma? Wǒ gāngcái méi tīng qīngchu.",
            "english": "Excuse me, could you say that again? I didn't catch it just now.",
            "category": "Clarifying",
            "level": "Beginner",
            "note": "Essential survival phrase for real-life speaking practice!",
        },
        {
            "traditional": "請問這個要怎麼念比較道地呢？",
            "pinyin": "Qǐngwèn zhège yào zěnme niàn bǐjiào dàodì ne?",
            "english": "How do locals naturally pronounce this?",
            "category": "Learning",
            "level": "Everyday",
            "note": "「道地」 (dàodì) means authentic or idiomatic in Taiwan.",
        },
        {
            "traditional": "方便的話，可以講慢一點點嗎？謝謝喔！",
            "pinyin": "Fāngbiàn dehuà, kěyǐ jiǎng màn yìdiǎndiǎn ma? Xièxie ō!",
            "english": "If it's convenient, could you speak just a little slower? Thanks!",
            "category": "Clarifying",
            "level": "Everyday",
            "note": "「一點點」 adds extra warmth and modesty in Taiwanese Mandarin.",
        },
        {
            "traditional": "原來如此！這樣講是不是比較自然？",
            "pinyin": "Yuánlái rúcǐ! Zhèyàng jiǎng shì bú shì bǐjiào zìrán?",
            "english": "Oh, I see! Is saying it this way more natural?",
            "category": "Learning",
            "level": "Everyday",
            "note": "Use this anytime you want to confirm your phrasing with a Taiwanese friend.",
        },
        {
            "traditional": "請問這裡有沒有英文版的說明？",
            "pinyin": "Qǐngwèn zhèlǐ yǒu méiyǒu Yīngwénbǎn de shuōmíng?",
            "english": "Excuse me, is there an English version of these instructions?",
            "category": "Practical",
            "level": "Beginner",
            "note": "Handy at clinics, post offices, and government service counters.",
        },
        {
            "traditional": "我想先確認一下時間跟地點，沒問題吧？",
            "pinyin": "Wǒ xiǎng xiān quèdìng yíxià shíjiān gēn dìdiǎn, méi wèntí ba?",
            "english": "I'd like to double-check the time and location first—does that sound good?",
            "category": "Practical",
            "level": "Local",
            "note": "Notice Taiwanese speakers love 「跟」 (gēn) for 'and' in casual speech.",
        },
        {
            "traditional": "太謝謝你了，你幫了我一個大忙耶！",
            "pinyin": "Tài xièxie nǐ le, nǐ bāng le wǒ yíge dàmáng yē!",
            "english": "Thank you so much, you really did me a huge favor!",
            "category": "Gratitude",
            "level": "Local",
            "note": "Ending with 「耶」 (yē) adds friendly Taiwanese warmth.",
        },
    ]
    sentences.extend(
        {**s, "level": _normalize_level_label(s.get("level"))}
        for s in base_sentences
    )

    return {
        "mode": "offline",
        "scene_title": f"Study Session: {doc.filename}",
        "source_label": f"Uploaded · {doc.filename} (Offline Mode)",
        "scene_summary": summary,
        "extracted_preview": preview,
        "partner_name": "Xiao-Yu (小宇)",
        "partner_role": "Friendly Taipei speaking tutor (offline fallback mode)",
        "opening_turn": {
            "traditional": "哈囉！我們現在用這個檔案來練習台灣華語吧！你可以試著念一句話給我看喔。",
            "pinyin": "Hāluō! Wǒmen xiànzài yòng zhège dàng'àn lái liànxí Táiwān Huáyǔ ba! Nǐ kěyǐ shìzhe niàn yí jù huà gěi wǒ kàn ō.",
            "english": "Hi! Let's practice Taiwan Mandarin with this file! Try speaking a sentence to me.",
            "coaching_tip": "Offline mode is active. Add a Gemini API key in Settings to unlock full multimodal image/PDF reading and dynamic AI dialogue.",
        },
        "key_vocabulary": vocab,
        "sentences": sentences[:10],
    }


def offline_chat_reply(
    user_message: str,
    context: Dict[str, Any] | None = None,
    focus_mode: bool = True,
) -> Dict[str, str]:
    """Produce an encouraging, natural Taiwan Mandarin reply without an API key."""
    msg = (user_message or "").strip()
    lower = msg.lower()
    ctx = context or {}
    scene = ctx.get("scene_title") or "這份資料"
    vocab = [v.get("traditional") for v in (ctx.get("key_vocabulary") or []) if isinstance(v, dict) and v.get("traditional")]
    sample_word = vocab[0] if vocab else scene

    if focus_mode and (any(k in lower for k in ["weather", "movie", "music", "hobby", "weekend", "sport"]) or any(k in msg for k in ["天氣", "電影", "音樂", "週末", "運動"])):
        trad = f"這個話題很有趣耶，不過我們現在先專心練習「{sample_word}」好不好？你想怎麼用它造句？"
        eng = f"That sounds fun, though let's stay focused on practicing '{sample_word}' from your material first! How would you use it in a sentence?"
        tip = "Focus on Uploaded Material is ON, so your partner gently steers off-topic chats back to your file."
    elif any(k in msg for k in ["謝謝", "感謝"]) or "thank" in lower:
        trad = "不客氣喔！你講得很自然耶，我們要不要再繼續練習下一句？"
        eng = "You're very welcome! You sounded super natural—want to practice the next sentence?"
        tip = "In Taiwan, 「不客氣喔」 or 「不會！」 (búhuì — 'not at all / no worries') are both very natural replies to thanks."
    elif any(k in msg for k in ["多少錢", "價格", "算錢", "結帳"]) or "price" in lower or "how much" in lower:
        trad = "這樣總共一百五十塊喔！請問你要刷卡還是付現金呢？"
        eng = "That comes to NT$150 altogether! Would you like to pay by card or cash?"
        tip = "In spoken Taiwan Mandarin, people say 「塊」 (kuài) instead of 「元」 (yuán) for NT dollars."
    elif any(k in msg for k in ["外帶", "內用", "吃", "喝", "點", "杯", "碗", "一份", "糖", "冰", "滷肉飯", "蚵仔煎", "麵線", "珍珠", "奶茶", "拿鐵", "便當", "辣", "香菜"]):
        trad = "好的沒問題！馬上幫你準備喔，旁邊可以先稍等一下下。"
        eng = "Sure, no problem! I'll prepare that right away—feel free to wait just a moment to the side."
        tip = "Notice 「一下下」 (yíxiàxià — 'just a tiny moment'), a very warm and common Taiwanese phrasing."
    elif any(k in msg for k in ["捷運", "怎麼走", "在哪", "出口", "轉乘"]) or "where" in lower or "direction" in lower:
        trad = "往前面直走大概兩分鐘，看到左手邊的手扶梯下去就到了喔！"
        eng = "Walk straight ahead for about two minutes, take the escalator on your left, and you're right there!"
        tip = "Always remember: 「捷運」 (MRT) and 「手扶梯」 (escalator) in Taiwan."
    elif any(k in msg for k in ["你好", "哈囉", "早安", "午安", "晚安"]) or "hello" in lower or "hi" in lower:
        if focus_mode:
            trad = f"哈囉！我們今天專心練習「{sample_word}」相關的對話吧！想先從哪一句開始呢？"
            eng = f"Hello! Let's focus on practicing '{sample_word}' from your material today! Which sentence would you like to start with?"
            tip = "Focus on Uploaded Material is ON — try tapping a sentence from the Daily Conversation Pack!"
        else:
            trad = "哈囉！很高興跟你練習台灣華語！今天想聊什麼日常話題都可以喔。"
            eng = "Hello! So glad to practice Taiwan Mandarin with you! We can chat about any everyday topic today."
            tip = "Focus Mode is OFF — free conversation mode is active."
    else:
        if focus_mode:
            trad = f"我聽到了喔！我們繼續圍繞「{sample_word}」練習吧，可以再說一句相關的話嗎？"
            eng = f"I heard you! Let's keep practicing around '{sample_word}'—can you say another sentence related to it?"
            tip = "Offline mode gives template replies while keeping Focus Mode active. Add a Gemini API key in Settings for live AI roleplay!"
        else:
            trad = f"我聽到了喔！你講得很棒耶，你平常在台灣生活最喜歡做什麼呢？"
            eng = "I heard you! You did great—what do you usually enjoy doing most in everyday life in Taiwan?"
            tip = "Focus Mode is OFF (free conversation). Add a Gemini API key in Settings for dynamic AI dialogue!"

    return {
        "traditional": trad,
        "pinyin": to_pinyin(trad),
        "english": eng,
        "coaching_tip": tip,
        "mode": "offline",
    }


def generate_more_sentences_offline(
    context: Dict[str, Any],
    existing_sentences: List[str],
    difficulty: str = "Medium",
) -> List[Dict[str, str]]:
    """Build fresh, non-duplicate offline sentences tailored to difficulty and file vocabulary."""
    level = _normalize_level_label(difficulty)
    seen = {_clean_key(s) for s in existing_sentences if s}

    vocab = [
        v for v in (context.get("key_vocabulary") or [])
        if isinstance(v, dict) and v.get("traditional")
    ]
    terms = [str(v["traditional"]).strip() for v in vocab]
    if not terms:
        terms = _extract_chinese_terms(str(context.get("extracted_preview") or ""), limit=5)
    if not terms:
        terms = ["這個", "資料", "說明", "問題"]

    t0 = terms[0]
    t1 = terms[1] if len(terms) > 1 else terms[0]
    t2 = terms[2] if len(terms) > 2 else t0
    t3 = terms[3] if len(terms) > 3 else t1

    candidates: List[Dict[str, str]] = []
    if level == "Easy":
        raw_easy = [
            (f"請問有「{t0}」嗎？", f"Excuse me, do you have '{t0}'?", "File Vocab", "Uses a core term straight from your material."),
            (f"不好意思，我要「{t1}」。", f"Excuse me, I would like '{t1}'.", "File Vocab", "Short everyday phrasing built around your file."),
            (f"請問「{t2}」在哪裡？", f"Excuse me, where is '{t2}'?", "File Vocab", "Super practical question using your file's exact word."),
            (f"這個是「{t0}」嗎？", f"Is this '{t0}'?", "File Vocab", "Great quick confirmation phrase."),
            (f"謝謝，我知道「{t3}」了。", f"Thanks, I understand '{t3}' now.", "File Vocab", "Simple, polite everyday response."),
            (f"不好意思，我可以看「{t1}」嗎？", f"Excuse me, may I look at '{t1}'?", "File Vocab", "Combines file content with polite starter 「不好意思」."),
        ]
        for trad, eng, cat, note in raw_easy:
            candidates.append({
                "traditional": trad,
                "pinyin": to_pinyin(trad),
                "english": eng,
                "category": cat,
                "level": "Easy",
                "note": note,
            })
    elif level == "Medium":
        raw_medium = [
            (f"順便問一下，「{t0}」跟「{t1}」哪一個比較受歡迎呢？", f"By the way, between '{t0}' and '{t1}', which one is more popular?", "Comparison", "New vocab: 順便 (by the way), 受歡迎 (popular)."),
            (f"如果我現在需要「{t0}」，大概還要等多久？", f"If I need '{t0}' right now, about how much longer is the wait?", "Follow-up", "New vocab: 如果 (if), 大概 (about/approximately)."),
            (f"不好意思，你可以簡單跟我介紹一下「{t2}」嗎？", f"Excuse me, could you briefly introduce '{t2}' to me?", "Explanation", "New vocab: 簡單 (briefly/simply), 介紹 (introduce/explain)."),
            (f"我覺得「{t1}」看起來滿不錯的，下次想再來試試看！", f"I think '{t1}' looks pretty good—I'd love to try it again next time!", "Reaction", "New vocab: 滿不錯的 (pretty good — classic Taiwan phrasing)."),
            (f"請問「{t3}」平常有沒有比較划算的搭配？", f"Excuse me, is there usually a better-value combo with '{t3}'?", "Practical", "New vocab: 平常 (usually), 划算 (good deal/worth it)."),
            (f"方便的話，可以幫我把「{t0}」的重點圈起來嗎？", f"If it's convenient, could you circle the key point about '{t0}' for me?", "Polite Request", "New vocab: 方便的話 (if convenient), 圈起來 (circle)."),
        ]
        for trad, eng, cat, note in raw_medium:
            candidates.append({
                "traditional": trad,
                "pinyin": to_pinyin(trad),
                "english": eng,
                "category": cat,
                "level": "Medium",
                "note": note,
            })
    else:
        raw_difficult = [
            ("說真的，我本來以為這裡會很複雜，結果比想像中清楚多了耶！", "Honestly, I thought this would be really complicated at first, but it turned out way clearer than I expected!", "Local Expression", "Idiomatic pattern: 本來以為…結果… (originally thought… but ended up…)."),
            ("要是時間來不及的話，我們乾脆先處理最重要的部分好了。", "If we're running out of time, why don't we just tackle the most important part first.", "Problem Solving", "Natural Taiwan connector: 乾脆 (might as well / just go ahead and)."),
            ("難怪大家都推薦這邊，實際來過一次才發現真的很值得。", "No wonder everyone recommends this place—you only realize how worth it it is after experiencing it yourself.", "Opinions", "Expressions: 難怪 (no wonder), 實際 (in practice/actually)."),
            ("早知道會這麼多人，我剛才就先預約或是提早出門了！", "If I'd known it would be this crowded, I would've booked ahead or left earlier!", "Hindsight", "Natural regret pattern: 早知道…就… (had I known…, I would have…)."),
            ("順帶一提，如果你最近還有機會來台北，記得一定要再揪我喔！", "By the way, if you get another chance to come to Taipei soon, make sure to invite me again!", "Social", "Classic Taiwanese casual verb: 揪 (jiū — invite/rally friends to hang out)."),
            ("雖然一開始聽不太懂當地人講這麼快，但習慣之後反而覺得滿親切的。", "Even though I couldn't quite follow locals speaking so fast at first, once you get used to it it actually feels really warm and friendly.", "Fluency", "Contrast pattern: 雖然…但…反而… (although… actually on the contrary…)."),
        ]
        for trad, eng, cat, note in raw_difficult:
            candidates.append({
                "traditional": trad,
                "pinyin": to_pinyin(trad),
                "english": eng,
                "category": cat,
                "level": "Difficult",
                "note": note,
            })

    fresh: List[Dict[str, str]] = []
    for item in candidates:
        key = _clean_key(item["traditional"])
        if not key or key in seen:
            continue
        seen.add(key)
        fresh.append(item)
        if len(fresh) >= 5:
            break

    return fresh
