import { DEFAULT_LANGUAGE, isSupportedLanguage, type SupportedLanguage } from "./language.ts";

/**
 * Fixed, human-written messages. These are what the customer sees when the
 * model cannot be used or cannot be trusted, so they must never depend on it.
 *
 * None of them states a time, a day, a price or a cover level: the same
 * guardrail that checks the model's replies also has to pass these.
 *
 * TRANSLATION STATUS: the English texts are mine. The Arabic, Hindi and Urdu
 * texts were AI-drafted and still need a native speaker's check before this
 * goes anywhere near a real customer.
 */

/** Exported so a test can check every message, not a hand-copied subset. */
export const FALLBACK_KEYS = [
  "unclear_voice",
  "unreadable_image",
  "photo_not_equipment",
  "unsupported_file",
  "empty_text",
  "ai_unavailable",
  "safe_generic_ack",
  "conversation_stalled",
  "safety_message",
  "outside_hours_note",
  "ask_missing",
  "emergency_line_note",
] as const;

export type FallbackKey = (typeof FALLBACK_KEYS)[number];

/** {{line}} is the only substitution; it is filled with the emergency number. */
type Messages = Record<FallbackKey, string>;

const EN: Messages = {
  unclear_voice:
    "Sorry, I could not hear your voice note clearly. Could you please send it again, or type your message?",
  unreadable_image:
    "Thank you for the photo. I could not read it clearly. Could you send a closer photo of the machine nameplate, with the serial number in focus?",
  photo_not_equipment:
    "Thank you for the photo. It does not look like the equipment. Could you send a photo of the machine nameplate or the controller screen?",
  empty_text:
    "I did not get any text in that message. Could you describe the problem, and tell me which machine it is?",
  conversation_stalled:
    "Thank you. I have noted everything I can collect here, and our service team will contact you directly to continue.",
  unsupported_file:
    "Sorry, I cannot open that type of file. Could you send a photo or a voice note, or type your message?",
  ai_unavailable:
    "Thank you. Your message has been received and logged for our service team. I cannot process the details automatically at the moment, so a colleague will follow up with you. Our dispatcher will agree any visit with you directly.",
  safe_generic_ack:
    "Thank you. I have logged your request for our service team. They will contact you to arrange the visit.",
  safety_message:
    "For your safety: if it is safe to do so, switch the equipment off at the isolator, keep everyone away from the area, and call our emergency line {{line}}.",
  outside_hours_note:
    "Our dispatcher desk is closed at the moment. The team will respond when the desk opens.",
  ask_missing:
    "Which machine is it? Please send the serial number or a photo of its nameplate.",
  emergency_line_note:
    "If this gets worse before the desk opens, you can reach our emergency line {{line}}.",
};

const AR: Messages = {
  unclear_voice:
    "عذرًا، لم أتمكن من سماع رسالتك الصوتية بوضوح. هل يمكنك إرسالها مرة أخرى أو كتابة رسالتك؟",
  unreadable_image:
    "شكرًا على الصورة. لم أتمكن من قراءتها بوضوح. هل يمكنك إرسال صورة أقرب للوحة بيانات الجهاز مع ظهور الرقم التسلسلي بوضوح؟",
  photo_not_equipment:
    "شكرًا على الصورة. لا تبدو صورة للجهاز. هل يمكنك إرسال صورة للوحة بيانات الجهاز أو لشاشة التحكم؟",
  empty_text:
    "لم أستلم أي نص في هذه الرسالة. هل يمكنك وصف المشكلة وتحديد الجهاز المقصود؟",
  conversation_stalled:
    "شكرًا لك. سجّلت كل ما أمكنني جمعه هنا، وسيتواصل معك فريق الخدمة مباشرة لمتابعة طلبك.",
  unsupported_file:
    "عذرًا، لا أستطيع فتح هذا النوع من الملفات. هل يمكنك إرسال صورة أو رسالة صوتية أو كتابة رسالتك؟",
  ai_unavailable:
    "شكرًا لك. وصلتنا رسالتك وتم تسجيلها لفريق الخدمة. لا أستطيع معالجة التفاصيل تلقائيًا في الوقت الحالي، وسيتابع معك أحد الزملاء. سيتفق معك مسؤول الجدولة على الزيارة مباشرة.",
  safe_generic_ack:
    "شكرًا لك. سجّلت طلبك لفريق الخدمة، وسيتواصلون معك لترتيب الزيارة.",
  safety_message:
    "من أجل سلامتك: إذا كان ذلك آمنًا، أوقف تشغيل الجهاز من مفتاح العزل، وأبعد الجميع عن المكان، واتصل بخط الطوارئ {{line}}.",
  outside_hours_note:
    "مكتب الجدولة مغلق حاليًا. سيرد عليك الفريق فور فتح المكتب.",
  ask_missing:
    "أي جهاز هو؟ يرجى إرسال الرقم التسلسلي أو صورة للوحة بياناته.",
  emergency_line_note:
    "إذا ساءت الحالة قبل فتح المكتب، يمكنك الاتصال بخط الطوارئ {{line}}.",
};

const HI: Messages = {
  unclear_voice:
    "माफ़ कीजिए, आपका वॉइस नोट स्पष्ट रूप से सुनाई नहीं दिया। कृपया इसे दोबारा भेजें, या अपना संदेश लिखकर भेजें।",
  unreadable_image:
    "फ़ोटो के लिए धन्यवाद। मैं इसे स्पष्ट रूप से नहीं पढ़ सका। कृपया मशीन की नेमप्लेट की नज़दीक से फ़ोटो भेजें, जिसमें सीरियल नंबर साफ़ दिखाई दे।",
  photo_not_equipment:
    "फ़ोटो के लिए धन्यवाद। यह उपकरण की तस्वीर नहीं लगती। कृपया मशीन की नेमप्लेट या कंट्रोलर स्क्रीन की फ़ोटो भेजें।",
  empty_text:
    "इस संदेश में कोई टेक्स्ट नहीं मिला। कृपया बताएं कि समस्या क्या है और कौन सी मशीन है?",
  conversation_stalled:
    "धन्यवाद। मैंने यहाँ जो जानकारी मिल सकी वह दर्ज कर ली है। आगे की बात के लिए हमारी सर्विस टीम आपसे सीधे संपर्क करेगी।",
  unsupported_file:
    "माफ़ कीजिए, मैं इस प्रकार की फ़ाइल नहीं खोल सकता। कृपया फ़ोटो या वॉइस नोट भेजें, या अपना संदेश लिखें।",
  ai_unavailable:
    "धन्यवाद। आपका संदेश मिल गया है और सर्विस टीम के लिए दर्ज कर लिया गया है। मैं विवरण स्वयं संसाधित नहीं कर पा रहा हूँ, इसलिए हमारी टीम आपसे संपर्क करेगी। विज़िट के बारे में डिस्पैचर आपसे सीधे बात करेंगे।",
  safe_generic_ack:
    "धन्यवाद। मैंने आपका अनुरोध सर्विस टीम के लिए दर्ज कर लिया है। विज़िट तय करने के लिए टीम आपसे संपर्क करेगी।",
  safety_message:
    "आपकी सुरक्षा के लिए: यदि सुरक्षित हो तो उपकरण को आइसोलेटर से बंद कर दें, सभी को उस जगह से दूर रखें, और हमारी आपातकालीन लाइन {{line}} पर कॉल करें।",
  outside_hours_note:
    "हमारा डिस्पैचर डेस्क इस समय बंद है। डेस्क खुलते ही टीम आपसे संपर्क करेगी।",
  ask_missing:
    "यह कौन सी मशीन है? कृपया सीरियल नंबर या उसकी नेमप्लेट की फ़ोटो भेजें।",
  emergency_line_note:
    "यदि डेस्क खुलने से पहले स्थिति और बिगड़े, तो आप हमारी आपातकालीन लाइन {{line}} पर कॉल कर सकते हैं।",
};

const UR: Messages = {
  unclear_voice:
    "معذرت، آپ کا وائس نوٹ واضح طور پر سنائی نہیں دیا۔ براہِ کرم اسے دوبارہ بھیجیں، یا اپنا پیغام لکھ کر بھیجیں۔",
  unreadable_image:
    "تصویر کے لیے شکریہ۔ میں اسے واضح طور پر نہیں پڑھ سکا۔ براہِ کرم مشین کی نیم پلیٹ کی قریب سے تصویر بھیجیں، جس میں سیریل نمبر صاف نظر آئے۔",
  photo_not_equipment:
    "تصویر کے لیے شکریہ۔ یہ آلے کی تصویر نہیں لگتی۔ براہِ کرم مشین کی نیم پلیٹ یا کنٹرولر اسکرین کی تصویر بھیجیں۔",
  empty_text:
    "اس پیغام میں کوئی متن نہیں ملا۔ براہِ کرم بتائیں کہ مسئلہ کیا ہے اور کون سی مشین ہے؟",
  conversation_stalled:
    "شکریہ۔ میں نے یہاں جو معلومات مل سکیں وہ درج کر لی ہیں۔ آگے کی بات کے لیے ہماری سروس ٹیم آپ سے براہِ راست رابطہ کرے گی۔",
  unsupported_file:
    "معذرت، میں اس قسم کی فائل نہیں کھول سکتا۔ براہِ کرم تصویر یا وائس نوٹ بھیجیں، یا اپنا پیغام لکھیں۔",
  ai_unavailable:
    "شکریہ۔ آپ کا پیغام موصول ہو گیا ہے اور سروس ٹیم کے لیے درج کر لیا گیا ہے۔ میں تفصیلات خودکار طریقے سے پروسیس نہیں کر پا رہا، اس لیے ہماری ٹیم آپ سے رابطہ کرے گی۔ وزٹ کے بارے میں ڈسپیچر آپ سے براہِ راست بات کریں گے۔",
  safe_generic_ack:
    "شکریہ۔ میں نے آپ کی درخواست سروس ٹیم کے لیے درج کر لی ہے۔ وزٹ طے کرنے کے لیے ٹیم آپ سے رابطہ کرے گی۔",
  safety_message:
    "آپ کی حفاظت کے لیے: اگر محفوظ ہو تو آلہ آئسولیٹر سے بند کر دیں، سب کو اس جگہ سے دور رکھیں، اور ہماری ایمرجنسی لائن {{line}} پر کال کریں۔",
  outside_hours_note:
    "ہمارا ڈسپیچر ڈیسک اس وقت بند ہے۔ ڈیسک کھلتے ہی ٹیم آپ سے رابطہ کرے گی۔",
  ask_missing:
    "یہ کون سی مشین ہے؟ براہِ کرم سیریل نمبر یا اس کی نیم پلیٹ کی تصویر بھیجیں۔",
  emergency_line_note:
    "اگر ڈیسک کھلنے سے پہلے صورتحال زیادہ خراب ہو جائے تو آپ ہماری ایمرجنسی لائن {{line}} پر رابطہ کر سکتے ہیں۔",
};

const BY_LANGUAGE: Record<SupportedLanguage, Messages> = { en: EN, ar: AR, hi: HI, ur: UR };

/**
 * A language we have no hand-written text for falls back to English rather
 * than to a machine translation we cannot read: a customer who gets English
 * is inconvenienced, one who gets a mistranslated safety instruction is not.
 */
export function fallbackMessage(
  key: FallbackKey,
  language: string,
  values: { line?: string } = {},
): string {
  const messages = isSupportedLanguage(language)
    ? BY_LANGUAGE[language]
    : BY_LANGUAGE[DEFAULT_LANGUAGE];

  const text = messages[key];
  return values.line ? text.replace(/\{\{line\}\}/g, values.line) : text;
}

export const __testing = { BY_LANGUAGE };
