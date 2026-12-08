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
  "requested_time_passed_on",
  "ask_which_machine",
  "confirm_machine",
  "ask_machine_description",
  "ask_symptom",
  "ask_identity",
  "ask_details",
  "logged_unverified",
] as const;

export type FallbackKey = (typeof FALLBACK_KEYS)[number];

/**
 * {{line}} is the emergency number. {{options}} is one or more machines named
 * the way the register names them - type and location, never a serial - so
 * the English words inside an Arabic or Urdu sentence are the same words that
 * are on the equipment and in front of the dispatcher.
 */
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
    "Thank you. I have logged your request for our service team. They will contact you to confirm the details.",
  safety_message:
    "For your safety: if it is safe to do so, switch the equipment off at the isolator, keep everyone away from the area, and call our emergency line {{line}}.",
  outside_hours_note:
    "Our dispatcher desk is closed at the moment. The team will respond when the desk opens.",
  ask_missing:
    "Which machine is it? Please send the serial number or a photo of its nameplate.",
  emergency_line_note:
    "If this gets worse before the desk opens, you can reach our emergency line {{line}}.",
  // Says that the time was passed on and that it is not agreed, and never
  // repeats the time itself: repeating it is how a customer ends up reading
  // their own request back as if we had accepted it.
  requested_time_passed_on:
    "I have passed your requested time on to our dispatcher. It is not confirmed yet; they will contact you to agree a visit.",
  ask_which_machine: "Which one is it: {{options}}?",
  confirm_machine: "Just to be sure I send the right details: is it {{options}}?",
  ask_machine_description:
    "Which unit is it? Please tell me what type it is and where it is - for example \"split AC, dining area\".",
  ask_symptom: "What is the unit doing wrong, and since when?",
  ask_identity: "Could you tell me your name, your company, and which site this is?",
  ask_details: "Could you tell me a little more, so I can pass this to our service team?",
  // For a sender we cannot look up. It promises the call-back our own policy
  // requires before any visit is booked, and no timeframe for it.
  logged_unverified:
    "Thank you. Your request has been logged for our service team. A colleague will call you back on this number to confirm the details.",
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
    "شكرًا لك. سجّلت طلبك لفريق الخدمة، وسيتواصلون معك لتأكيد التفاصيل.",
  safety_message:
    "من أجل سلامتك: إذا كان ذلك آمنًا، أوقف تشغيل الجهاز من مفتاح العزل، وأبعد الجميع عن المكان، واتصل بخط الطوارئ {{line}}.",
  outside_hours_note:
    "مكتب الجدولة مغلق حاليًا. سيرد عليك الفريق فور فتح المكتب.",
  ask_missing:
    "أي جهاز هو؟ يرجى إرسال الرقم التسلسلي أو صورة للوحة بياناته.",
  emergency_line_note:
    "إذا ساءت الحالة قبل فتح المكتب، يمكنك الاتصال بخط الطوارئ {{line}}.",
  requested_time_passed_on:
    "لقد أبلغت الموزّع بالوقت الذي طلبته. لم يتم تأكيده بعد؛ سيتواصل معك للاتفاق على الزيارة.",
  ask_which_machine: "أي وحدة هي؟ الوحدة الموجودة في {{options}}؟",
  confirm_machine: "للتأكد من إرسال التفاصيل الصحيحة: هل هي الوحدة الموجودة في {{options}}؟",
  ask_machine_description:
    "أي وحدة هي؟ من فضلك أخبرني بنوعها وأين توجد، مثلاً: مكيف سبليت في صالة الطعام.",
  ask_symptom: "ما المشكلة في الجهاز، ومنذ متى؟",
  ask_identity: "هل يمكنك إخباري باسمك واسم شركتك وأي موقع هذا؟",
  ask_details: "هل يمكنك إخباري بالمزيد حتى أتمكن من تحويل طلبك إلى فريق الخدمة؟",
  logged_unverified:
    "شكرًا لك. تم تسجيل طلبك لفريق الخدمة. سيتصل بك أحد الزملاء على هذا الرقم لتأكيد التفاصيل.",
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
    "धन्यवाद। मैंने आपका अनुरोध सर्विस टीम के लिए दर्ज कर लिया है। विवरण की पुष्टि के लिए टीम आपसे संपर्क करेगी।",
  safety_message:
    "आपकी सुरक्षा के लिए: यदि सुरक्षित हो तो उपकरण को आइसोलेटर से बंद कर दें, सभी को उस जगह से दूर रखें, और हमारी आपातकालीन लाइन {{line}} पर कॉल करें।",
  outside_hours_note:
    "हमारा डिस्पैचर डेस्क इस समय बंद है। डेस्क खुलते ही टीम आपसे संपर्क करेगी।",
  ask_missing:
    "यह कौन सी मशीन है? कृपया सीरियल नंबर या उसकी नेमप्लेट की फ़ोटो भेजें।",
  emergency_line_note:
    "यदि डेस्क खुलने से पहले स्थिति और बिगड़े, तो आप हमारी आपातकालीन लाइन {{line}} पर कॉल कर सकते हैं।",
  requested_time_passed_on:
    "आपका अनुरोधित समय हमारे डिस्पैचर तक पहुँचा दिया गया है। इसकी पुष्टि नहीं हुई है; वे आपसे संपर्क करके विज़िट तय करेंगे।",
  ask_which_machine: "यह कौन सी यूनिट है - {{options}} में लगी हुई?",
  confirm_machine: "सही जानकारी भेजने के लिए पुष्टि कर लूँ: क्या यह {{options}} वाली यूनिट है?",
  ask_machine_description:
    "यह कौन सी यूनिट है? कृपया बताएं कि यह किस प्रकार की है और कहाँ लगी है - जैसे \"स्प्लिट एसी, डाइनिंग एरिया\"।",
  ask_symptom: "यूनिट में क्या समस्या आ रही है, और कब से?",
  ask_identity: "कृपया अपना नाम, अपनी कंपनी और यह कौन सा साइट है, बता दीजिए?",
  ask_details: "कृपया थोड़ा और बताइए, ताकि मैं इसे हमारी सर्विस टीम तक पहुँचा सकूँ।",
  logged_unverified:
    "धन्यवाद। आपका अनुरोध हमारी सर्विस टीम के लिए दर्ज कर लिया गया है। हमारा एक सहयोगी विवरण की पुष्टि के लिए आपको इसी नंबर पर कॉल करेगा।",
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
    "شکریہ۔ میں نے آپ کی درخواست سروس ٹیم کے لیے درج کر لی ہے۔ تفصیلات کی تصدیق کے لیے ٹیم آپ سے رابطہ کرے گی۔",
  safety_message:
    "آپ کی حفاظت کے لیے: اگر محفوظ ہو تو آلہ آئسولیٹر سے بند کر دیں، سب کو اس جگہ سے دور رکھیں، اور ہماری ایمرجنسی لائن {{line}} پر کال کریں۔",
  outside_hours_note:
    "ہمارا ڈسپیچر ڈیسک اس وقت بند ہے۔ ڈیسک کھلتے ہی ٹیم آپ سے رابطہ کرے گی۔",
  ask_missing:
    "یہ کون سی مشین ہے؟ براہِ کرم سیریل نمبر یا اس کی نیم پلیٹ کی تصویر بھیجیں۔",
  emergency_line_note:
    "اگر ڈیسک کھلنے سے پہلے صورتحال زیادہ خراب ہو جائے تو آپ ہماری ایمرجنسی لائن {{line}} پر رابطہ کر سکتے ہیں۔",
  requested_time_passed_on:
    "آپ کا مطلوبہ وقت ہمارے ڈسپیچر تک پہنچا دیا گیا ہے۔ اس کی تصدیق نہیں ہوئی؛ وہ وزٹ طے کرنے کے لیے آپ سے رابطہ کریں گے۔",
  ask_which_machine: "یہ کون سی یونٹ ہے - {{options}} میں لگی ہوئی؟",
  confirm_machine: "درست تفصیلات بھیجنے کے لیے تصدیق کر لوں: کیا یہ {{options}} والی یونٹ ہے؟",
  ask_machine_description:
    "یہ کون سی یونٹ ہے؟ براہِ کرم بتائیں کہ یہ کس قسم کی ہے اور کہاں لگی ہے - مثلاً \"سپلٹ اے سی، ڈائننگ ایریا\"۔",
  ask_symptom: "یونٹ میں کیا خرابی ہے، اور کب سے؟",
  ask_identity: "براہِ کرم اپنا نام، اپنی کمپنی اور یہ کون سی سائٹ ہے، بتا دیجیے؟",
  ask_details: "براہِ کرم کچھ مزید بتائیں، تاکہ میں یہ ہماری سروس ٹیم تک پہنچا سکوں۔",
  logged_unverified:
    "شکریہ۔ آپ کی درخواست سروس ٹیم کے لیے درج کر لی گئی ہے۔ ہمارا ایک ساتھی تفصیلات کی تصدیق کے لیے آپ کو اسی نمبر پر کال کرے گا۔",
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
  values: { line?: string; options?: string } = {},
): string {
  const messages = isSupportedLanguage(language)
    ? BY_LANGUAGE[language]
    : BY_LANGUAGE[DEFAULT_LANGUAGE];

  let text = messages[key];
  if (values.line) text = text.replace(/\{\{line\}\}/g, values.line);
  if (values.options) text = text.replace(/\{\{options\}\}/g, values.options);
  return text;
}

export const __testing = { BY_LANGUAGE };
