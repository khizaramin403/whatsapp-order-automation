import { OrderStatus, OrderType, PaymentMethod, PaymentStatus } from "@prisma/client";

export interface DemoTranslation {
  name: string;
  desc: string;
  aliases: string[];
}

export interface DemoCategoryDef {
  key: string;
  sort_order: number;
  translations: {
    en: DemoTranslation;
    ar: DemoTranslation;
    "ur-Latn": DemoTranslation;
  };
}

export interface DemoItemDef {
  categoryKey: string;
  price: number; // Integer minor units (PKR * 100)
  sort_order: number;
  translations: {
    en: DemoTranslation;
    ar: DemoTranslation;
    "ur-Latn": DemoTranslation;
  };
}

export interface DemoCustomerDef {
  name: string;
  phone: string; // Strictly reserved +000 555 range (never real numbers)
  language: "en" | "ar" | "ur-Latn";
  last_address: string;
}

export interface DemoOrderSpec {
  num: string;
  customerIndex: number;
  type: OrderType;
  status: OrderStatus;
  payment_method: PaymentMethod;
  payment_status: PaymentStatus;
  hasProof: boolean;
  daysAgo: number; // 0 = today, 1..13 = past days
  hourOfDay: number; // Hotel local hour (11..23)
  minuteOfHour: number;
  items: Array<{ itemIndex: number; qty: number }>;
}

export const DEMO_CATEGORIES: DemoCategoryDef[] = [
  {
    key: "starters",
    sort_order: 1,
    translations: {
      en: {
        name: "Starters & Soups",
        desc: "Hot soups, samosas, and fried fish starters",
        aliases: ["starter", "starters", "soup", "soups", "samosa"],
      },
      ar: {
        name: "المقبلات والشوربات",
        desc: "شوربات ساخنة وسمبوسة وأصابع سمك",
        aliases: ["مقبلات", "شوربة", "سمبوسة"],
      },
      "ur-Latn": {
        name: "Starters aur Soups",
        desc: "Garam soup, samosay aur finger fish",
        aliases: ["starter", "starters", "soup", "samosa", "shuruat"],
      },
    },
  },
  {
    key: "burgers",
    sort_order: 2,
    translations: {
      en: {
        name: "Burgers & Rolls",
        desc: "Crispy zinger burgers and paratha rolls",
        aliases: ["burger", "burgers", "zinger", "roll", "rolls", "paratha roll"],
      },
      ar: {
        name: "برجر ولفائف",
        desc: "برجر زنجر مقرمش ولفائف براتا مشوية",
        aliases: ["برجر", "زنجر", "لفائف", "رول"],
      },
      "ur-Latn": {
        name: "Burgers aur Rolls",
        desc: "Crispy zinger burger aur paratha rolls",
        aliases: ["burger", "zinger", "roll", "paratha roll"],
      },
    },
  },
  {
    key: "bbq",
    sort_order: 3,
    translations: {
      en: {
        name: "BBQ & Grills",
        desc: "Charcoal chicken tikka, boti, and seekh kabab",
        aliases: ["bbq", "grill", "tikka", "kabab", "kebab", "boti"],
      },
      ar: {
        name: "مشويات الفحم",
        desc: "دجاج تكا وبوتي وكباب سيخ على الفحم",
        aliases: ["مشويات", "تكة", "كباب", "بوتي"],
      },
      "ur-Latn": {
        name: "BBQ aur Tikka",
        desc: "Koylay par bana tikka, malai boti aur seekh kabab",
        aliases: ["bbq", "tikka", "kabab", "kebab", "boti", "seekh"],
      },
    },
  },
  {
    key: "karahi",
    sort_order: 4,
    translations: {
      en: {
        name: "Karahi & Handi",
        desc: "Fresh wok karahi and creamy boneless handi",
        aliases: ["karahi", "karai", "handi", "curry", "salan"],
      },
      ar: {
        name: "كراهي وهاندي",
        desc: "كراهي طازج وهاندي بالكريمة والتوابل",
        aliases: ["كراهي", "هاندي", "ايدام", "كاري"],
      },
      "ur-Latn": {
        name: "Karahi aur Handi",
        desc: "Taaza karahi aur boneless makhani handi",
        aliases: ["karahi", "karai", "handi", "salan"],
      },
    },
  },
  {
    key: "biryani",
    sort_order: 5,
    translations: {
      en: {
        name: "Biryani & Pulao",
        desc: "Steamed basmati biryani and beef pulao",
        aliases: ["biryani", "pulao", "rice", "chawal"],
      },
      ar: {
        name: "برياني وبولاو",
        desc: "أرز برياني بالبخار وبولاو باللحم",
        aliases: ["برياني", "بولاو", "ارز", "رز"],
      },
      "ur-Latn": {
        name: "Biryani aur Pulao",
        desc: "Basmati dum biryani aur beef pulao",
        aliases: ["biryani", "baryani", "pulao", "chawal"],
      },
    },
  },
  {
    key: "naan",
    sort_order: 6,
    translations: {
      en: {
        name: "Naan & Roti",
        desc: "Tandoor-baked roti, roghni, garlic, and cheese naan",
        aliases: ["naan", "nan", "roti", "bread", "tandoor"],
      },
      ar: {
        name: "نان وروتي",
        desc: "خبز تنور روتي ونان بالثوم والجبن",
        aliases: ["نان", "روتي", "خبز"],
      },
      "ur-Latn": {
        name: "Naan aur Roti",
        desc: "Tandoori roti, roghni, garlic aur cheese naan",
        aliases: ["naan", "nan", "roti", "chapati"],
      },
    },
  },
  {
    key: "desserts",
    sort_order: 7,
    translations: {
      en: {
        name: "Desserts",
        desc: "Warm gulab jamun, kheer, halwa, and kulfi",
        aliases: ["dessert", "desserts", "sweet", "meetha", "mithai"],
      },
      ar: {
        name: "الحلويات",
        desc: "غلاب جامون وكير وحلوى الجزر وكولفي",
        aliases: ["حلويات", "حلوى", "حلى"],
      },
      "ur-Latn": {
        name: "Meetha",
        desc: "Garam gulab jamun, kheer, halwa aur matka kulfi",
        aliases: ["meetha", "mithai", "sweet", "kheer", "gulab jamun"],
      },
    },
  },
  {
    key: "drinks",
    sort_order: 8,
    translations: {
      en: {
        name: "Drinks & Chai",
        desc: "Fresh lime, mint margarita, mango lassi, and chai",
        aliases: ["drink", "drinks", "chai", "tea", "lassi", "juice"],
      },
      ar: {
        name: "مشروبات وشاي",
        desc: "ليمون بالنعناع ولاسي مانجو وشاي كشميري",
        aliases: ["مشروبات", "شاي", "عصير", "لاسي"],
      },
      "ur-Latn": {
        name: "Drinks aur Chai",
        desc: "Mint margarita, mango lassi, lime soda aur chai",
        aliases: ["drink", "drinks", "chai", "lassi", "soda", "pani"],
      },
    },
  },
];

export const DEMO_ITEMS: DemoItemDef[] = [
  // 1. Starters & Soups (4)
  {
    categoryKey: "starters",
    price: 35000,
    sort_order: 1,
    translations: {
      en: { name: "Chicken Corn Soup", desc: "Chicken broth with sweet corn and egg", aliases: ["chicken corn soup", "corn soup", "soup"] },
      ar: { name: "شوربة ذرة بالدجاج", desc: "مرق دجاج مع الذرة الحلوة والبيض", aliases: ["شوربة ذرة", "شوربة دجاج"] },
      "ur-Latn": { name: "Chicken Corn Soup", desc: "Chicken stock, makkai aur anda", aliases: ["corn soup", "chicken soup", "soup"] },
    },
  },
  {
    categoryKey: "starters",
    price: 38000,
    sort_order: 2,
    translations: {
      en: { name: "Hot & Sour Soup", desc: "Spicy broth with chicken, mushrooms, and veggies", aliases: ["hot and sour soup", "hot & sour", "hot soup"] },
      ar: { name: "شوربة حار وحامض", desc: "شوربة حارة بالدجاج والفطر والخضار", aliases: ["شوربة حارة", "شوربة حامض"] },
      "ur-Latn": { name: "Hot and Sour Soup", desc: "Tez masalay wala chicken aur sabzi soup", aliases: ["hot and sour", "hot sour soup"] },
    },
  },
  {
    categoryKey: "starters",
    price: 79000,
    sort_order: 3,
    translations: {
      en: { name: "Crispy Finger Fish", desc: "Fried boneless fish strips with tartar dip", aliases: ["finger fish", "fried fish", "fish"] },
      ar: { name: "أصابع سمك مقرمشة", desc: "شرائح سمك مقلية مع صلصة تارتار", aliases: ["اصابع سمك", "سمك مقلي", "سمك"] },
      "ur-Latn": { name: "Crispy Finger Fish", desc: "Tali hui boneless machhli aur tartar sauce", aliases: ["finger fish", "machhli", "machli", "fish"] },
    },
  },
  {
    categoryKey: "starters",
    price: 28000,
    sort_order: 4,
    translations: {
      en: { name: "Chicken Samosa (4 pcs)", desc: "4 crispy pastry samosas with mint chutney", aliases: ["chicken samosa", "samosa", "samosay"] },
      ar: { name: "سمبوسة دجاج (4 قطع)", desc: "4 قطع سمبوسة دجاج مع صلصة النعناع", aliases: ["سمبوسة دجاج", "سمبوسة"] },
      "ur-Latn": { name: "Chicken Samosa (4)", desc: "4 chicken samosay aur podina chatni", aliases: ["samosa", "samosay", "chicken samosa"] },
    },
  },

  // 2. Burgers & Rolls (5)
  {
    categoryKey: "burgers",
    price: 55000,
    sort_order: 1,
    translations: {
      en: { name: "Zinger Burger", desc: "Crispy fried chicken thigh with mayo and lettuce", aliases: ["zinger", "zinger burger", "chicken burger", "crispy burger"] },
      ar: { name: "برجر زنجر", desc: "دجاج مقلي مقرمش مع المايونيز والخس", aliases: ["زنجر", "برجر زنجر", "برجر دجاج"] },
      "ur-Latn": { name: "Zinger Burger", desc: "Kurkura chicken fillet mayo aur salad ke sath", aliases: ["zinger", "zinger burger", "zingar", "burger"] },
    },
  },
  {
    categoryKey: "burgers",
    price: 78000,
    sort_order: 2,
    translations: {
      en: { name: "Double Zinger Burger", desc: "Two crispy chicken fillets with cheddar cheese", aliases: ["double zinger", "double zinger burger", "cheese zinger"] },
      ar: { name: "دبل برجر زنجر", desc: "قطعتان دجاج مقرمش مع جبنة شيدر", aliases: ["دبل زنجر", "زنجر دبل"] },
      "ur-Latn": { name: "Double Zinger Burger", desc: "Do crispy chicken pieces aur cheddar cheese", aliases: ["double zinger", "double zinger burger"] },
    },
  },
  {
    categoryKey: "burgers",
    price: 69000,
    sort_order: 3,
    translations: {
      en: { name: "Beef Smash Burger", desc: "Double grilled beef patty with cheese and house sauce", aliases: ["beef burger", "smash burger", "beef smash"] },
      ar: { name: "برجر لحم سماش", desc: "شريحتا لحم بقري مشوي مع الجبن والصلصة", aliases: ["برجر لحم", "سماش برجر"] },
      "ur-Latn": { name: "Beef Smash Burger", desc: "Grilled beef patty cheese aur burger sauce", aliases: ["beef burger", "smash burger"] },
    },
  },
  {
    categoryKey: "burgers",
    price: 36000,
    sort_order: 4,
    translations: {
      en: { name: "Chicken Tikka Roll", desc: "Charcoal chicken tikka wrapped in crisp paratha", aliases: ["tikka roll", "chicken roll", "paratha roll"] },
      ar: { name: "رول دجاج تكا", desc: "دجاج تكا مشوي ملفوف في خبز براتا", aliases: ["رول تكا", "رول دجاج"] },
      "ur-Latn": { name: "Chicken Tikka Roll", desc: "Paratha mein lapeta hua chicken tikka aur chatni", aliases: ["tikka roll", "chicken roll", "paratha roll"] },
    },
  },
  {
    categoryKey: "burgers",
    price: 42000,
    sort_order: 5,
    translations: {
      en: { name: "Malai Boti Roll", desc: "Creamy malai boti and garlic mayo in paratha", aliases: ["malai boti roll", "malai roll", "boti roll"] },
      ar: { name: "رول ملاي بوتي", desc: "ملاي بوتي كريمي مع صوص الثوم في براتا", aliases: ["رول ملاي بوتي", "ملاي رول"] },
      "ur-Latn": { name: "Malai Boti Roll", desc: "Creamy malai boti aur garlic mayo paratha roll", aliases: ["malai boti roll", "malai roll", "boti roll"] },
    },
  },

  // 3. BBQ & Grills (5)
  {
    categoryKey: "bbq",
    price: 48000,
    sort_order: 1,
    translations: {
      en: { name: "Chicken Tikka Quarter", desc: "Charcoal-grilled spiced chicken leg or chest", aliases: ["chicken tikka", "tikka", "tikka piece", "leg tikka"] },
      ar: { name: "ربع دجاج تكا", desc: "دجاج متبل مشوي على الفحم", aliases: ["تكة دجاج", "دجاج تكا", "تكة"] },
      "ur-Latn": { name: "Chicken Tikka Piece", desc: "Koylay par bana masalaydar chicken tikka", aliases: ["chicken tikka", "tikka", "tikka piece"] },
    },
  },
  {
    categoryKey: "bbq",
    price: 65000,
    sort_order: 2,
    translations: {
      en: { name: "Beef Seekh Kabab (4)", desc: "4 minced beef skewers grilled over charcoal", aliases: ["seekh kabab", "beef kabab", "kabab", "kebab"] },
      ar: { name: "سيخ كباب لحم (4)", desc: "4 أسياخ لحم مفروم مشوية على الفحم", aliases: ["كباب لحم", "سيخ كباب", "كباب"] },
      "ur-Latn": { name: "Beef Seekh Kabab (4)", desc: "4 koylay par banay beef seekh kabab", aliases: ["seekh kabab", "beef kabab", "kabab", "kebab"] },
    },
  },
  {
    categoryKey: "bbq",
    price: 79000,
    sort_order: 3,
    translations: {
      en: { name: "Chicken Malai Boti", desc: "Boneless chicken cubes marinated in yogurt and cream", aliases: ["malai boti", "chicken boti", "boneless boti"] },
      ar: { name: "ملاي بوتي دجاج", desc: "مكعبات دجاج مسحب متبلة بالزبادي والكريمة", aliases: ["ملاي بوتي", "دجاج بوتي"] },
      "ur-Latn": { name: "Chicken Malai Boti", desc: "Dahi aur malai mein bani boneless chicken boti", aliases: ["malai boti", "boti", "malai"] },
    },
  },
  {
    categoryKey: "bbq",
    price: 68000,
    sort_order: 4,
    translations: {
      en: { name: "Reshmi Kabab (4 pcs)", desc: "4 tender minced chicken kababs with herbs", aliases: ["reshmi kabab", "chicken kabab", "reshmi"] },
      ar: { name: "كباب رشمي دجاج (4)", desc: "4 أسياخ دجاج مفروم طري بالأعشاب", aliases: ["كباب رشمي", "كباب دجاج"] },
      "ur-Latn": { name: "Chicken Reshmi Kabab", desc: "Naram aur masalaydar 4 chicken reshmi kabab", aliases: ["reshmi kabab", "chicken kabab"] },
    },
  },
  {
    categoryKey: "bbq",
    price: 185000,
    sort_order: 5,
    translations: {
      en: { name: "Mixed BBQ Platter", desc: "Tikka, 4 seekh kabab, malai boti, and 2 naan", aliases: ["bbq platter", "mix platter", "family bbq"] },
      ar: { name: "طبق مشويات مشكل", desc: "تكة و4 كباب وملاي بوتي مع 2 خبز نان", aliases: ["طبق مشويات", "مشويات مشكل"] },
      "ur-Latn": { name: "Mixed BBQ Platter", desc: "Tikka, 4 seekh kabab, malai boti aur 2 naan", aliases: ["bbq platter", "mix bbq", "platter"] },
    },
  },

  // 4. Karahi & Handi (5)
  {
    categoryKey: "karahi",
    price: 115000,
    sort_order: 1,
    translations: {
      en: { name: "Chicken Karahi Half", desc: "Half kg chicken cooked in tomato, ginger, and chilies", aliases: ["chicken karahi", "half karahi", "karahi", "karai"] },
      ar: { name: "كراهي دجاج (نصف)", desc: "نصف كيلو دجاج بالطماطم والزنجبيل والفلفل", aliases: ["كراهي دجاج", "كراهي نصف"] },
      "ur-Latn": { name: "Chicken Karahi Half", desc: "Aadha kilo tamatar aur adrak wali chicken karahi", aliases: ["chicken karahi", "half karahi", "karahi", "karai"] },
    },
  },
  {
    categoryKey: "karahi",
    price: 210000,
    sort_order: 2,
    translations: {
      en: { name: "Chicken Karahi Full", desc: "1 kg fresh chicken wok karahi for 3-4 people", aliases: ["full chicken karahi", "full karahi", "1kg karahi"] },
      ar: { name: "كراهي دجاج (كامل)", desc: "كيلو كامل دجاج كراهي يكفي 3-4 أشخاص", aliases: ["كراهي كامل", "كراهي دجاج كامل"] },
      "ur-Latn": { name: "Chicken Karahi Full", desc: "1 kilo chicken karahi 3 se 4 afrad ke liye", aliases: ["full karahi", "chicken karahi full"] },
    },
  },
  {
    categoryKey: "karahi",
    price: 185000,
    sort_order: 3,
    translations: {
      en: { name: "Mutton Karahi Half", desc: "Half kg fresh mutton cooked with black pepper", aliases: ["mutton karahi", "mutton karai", "bakra karahi"] },
      ar: { name: "كراهي لحم ضأن (نصف)", desc: "نصف كيلو لحم ضأن طازج بالفلفل الأسود", aliases: ["كراهي لحم", "كراهي ضان"] },
      "ur-Latn": { name: "Mutton Karahi Half", desc: "Aadha kilo kali mirch aur tamatar wali mutton karahi", aliases: ["mutton karahi", "mutton karai", "bakra karahi"] },
    },
  },
  {
    categoryKey: "karahi",
    price: 125000,
    sort_order: 4,
    translations: {
      en: { name: "Chicken Makhani Handi", desc: "Boneless chicken in creamy butter and tomato gravy", aliases: ["makhani handi", "chicken handi", "butter chicken"] },
      ar: { name: "هاندي دجاج بالزبدة", desc: "دجاج مسحب بصلصة الزبدة والكريمة", aliases: ["هاندي دجاج", "دجاج بالزبدة"] },
      "ur-Latn": { name: "Chicken Makhani Handi", desc: "Boneless chicken makkhan aur cream handi", aliases: ["makhani handi", "chicken handi", "handi"] },
    },
  },
  {
    categoryKey: "karahi",
    price: 98000,
    sort_order: 5,
    translations: {
      en: { name: "Paneer Reshmi Handi", desc: "Cottage cheese cubes in mild spiced cream gravy", aliases: ["paneer handi", "paneer", "veg handi"] },
      ar: { name: "هاندي بانير رشمي", desc: "مكعبات جبن طازج بصلصة كريمة متبلة", aliases: ["هاندي بانير", "بانير"] },
      "ur-Latn": { name: "Paneer Reshmi Handi", desc: "Halkay masalay aur cream mein bana paneer", aliases: ["paneer handi", "paneer"] },
    },
  },

  // 5. Biryani & Pulao (4)
  {
    categoryKey: "biryani",
    price: 52000,
    sort_order: 1,
    translations: {
      en: { name: "Chicken Dum Biryani", desc: "Basmati rice steamed with spiced chicken and raita", aliases: ["chicken biryani", "biryani", "dum biryani", "baryani"] },
      ar: { name: "برياني دجاج دوم", desc: "أرز بسمتي بالبخار مع دجاج متبل ورايتا", aliases: ["برياني دجاج", "برياني"] },
      "ur-Latn": { name: "Chicken Dum Biryani", desc: "Masalaydar chicken dum biryani raita ke sath", aliases: ["chicken biryani", "biryani", "baryani", "dum biryani"] },
    },
  },
  {
    categoryKey: "biryani",
    price: 68000,
    sort_order: 2,
    translations: {
      en: { name: "Beef Kabuli Pulao", desc: "Slow-cooked beef broth rice with raisins and carrots", aliases: ["beef pulao", "kabuli pulao", "pulao"] },
      ar: { name: "بولاو لحم كابولي", desc: "أرز بمرق اللحم مع الزبيب والجزر", aliases: ["بولاو لحم", "كابولي بولاو", "بولاو"] },
      "ur-Latn": { name: "Beef Kabuli Pulao", desc: "Yakhni beef pulao meway aur gajar ke sath", aliases: ["beef pulao", "kabuli pulao", "pulao"] },
    },
  },
  {
    categoryKey: "biryani",
    price: 85000,
    sort_order: 3,
    translations: {
      en: { name: "Mutton Biryani", desc: "Tender mutton pieces layered with saffron basmati", aliases: ["mutton biryani", "gosht biryani"] },
      ar: { name: "برياني لحم ضأن", desc: "قطع لحم ضأن طرية مع أرز بسمتي بالزعفران", aliases: ["برياني لحم", "برياني ضان"] },
      "ur-Latn": { name: "Mutton Biryani", desc: "Naram mutton aur zafrani basmati biryani", aliases: ["mutton biryani", "gosht biryani"] },
    },
  },
  {
    categoryKey: "biryani",
    price: 26000,
    sort_order: 4,
    translations: {
      en: { name: "Plain Basmati Rice", desc: "Steamed white basmati rice with light cumin", aliases: ["plain rice", "white rice", "zeera rice", "rice"] },
      ar: { name: "أرز بسمتي سادة", desc: "أرز أبيض بالبخار مع كمون خفيف", aliases: ["ارز ابيض", "ارز سادة"] },
      "ur-Latn": { name: "Saada Basmati Chawal", desc: "Ublay hue safaid basmati chawal", aliases: ["saada chawal", "plain rice", "chawal"] },
    },
  },

  // 6. Naan & Roti (4)
  {
    categoryKey: "naan",
    price: 4500,
    sort_order: 1,
    translations: {
      en: { name: "Tandoori Roti", desc: "Whole-wheat flatbread baked fresh in clay tandoor", aliases: ["roti", "tandoori roti", "chapati"] },
      ar: { name: "روتي تنوري", desc: "خبز قمح طازج مخبوز في التنور", aliases: ["روتي", "خبز تنور"] },
      "ur-Latn": { name: "Tandoori Roti", desc: "Matti ke tandoor mein paki taaza roti", aliases: ["roti", "tandoori roti", "sadi roti"] },
    },
  },
  {
    categoryKey: "naan",
    price: 11000,
    sort_order: 2,
    translations: {
      en: { name: "Roghni Naan", desc: "Soft sesame naan brushed with melted butter", aliases: ["roghni naan", "naan", "butter naan", "nan"] },
      ar: { name: "نان روغني بالزبدة", desc: "خبز نان بالسمسم مدهون بالزبدة", aliases: ["نان روغني", "نان"] },
      "ur-Latn": { name: "Roghni Naan", desc: "Til aur makkhan laga naram roghni naan", aliases: ["roghni naan", "naan", "nan"] },
    },
  },
  {
    categoryKey: "naan",
    price: 14000,
    sort_order: 3,
    translations: {
      en: { name: "Garlic Naan", desc: "Freshly baked naan topped with chopped garlic", aliases: ["garlic naan", "lehsan naan"] },
      ar: { name: "نان بالثوم", desc: "خبز نان طازج مغطى بالثوم المفروم", aliases: ["نان بالثوم", "نان ثوم"] },
      "ur-Latn": { name: "Garlic Naan", desc: "Lehsan aur dhaniya laga garma garam naan", aliases: ["garlic naan", "lehsan naan"] },
    },
  },
  {
    categoryKey: "naan",
    price: 29000,
    sort_order: 4,
    translations: {
      en: { name: "Cheese Naan", desc: "Warm tandoori naan stuffed with melted mozzarella", aliases: ["cheese naan", "stuffed naan"] },
      ar: { name: "نان محشو بالجبن", desc: "خبز نان دافئ محشو بجبنة الموزاريلا", aliases: ["نان جبن", "خبز بالجبن"] },
      "ur-Latn": { name: "Cheese Naan", desc: "Mozzarella cheese se bhara hua naan", aliases: ["cheese naan", "cheeze naan"] },
    },
  },

  // 7. Desserts (4)
  {
    categoryKey: "desserts",
    price: 28000,
    sort_order: 1,
    translations: {
      en: { name: "Gulab Jamun (4 pcs)", desc: "4 warm milk dumplings soaked in cardamom syrup", aliases: ["gulab jamun", "jamun", "sweet"] },
      ar: { name: "غلاب جامون (4 قطع)", desc: "4 كرات حليب دافئة بالشيرة والهيل", aliases: ["غلاب جامون", "جامون"] },
      "ur-Latn": { name: "Gulab Jamun (4)", desc: "Garam sheere mein doobay 4 gulab jamun", aliases: ["gulab jamun", "jamun"] },
    },
  },
  {
    categoryKey: "desserts",
    price: 32000,
    sort_order: 2,
    translations: {
      en: { name: "Shahi Kheer", desc: "Chilled rice pudding topped with pistachios and almonds", aliases: ["kheer", "shahi kheer", "rice pudding"] },
      ar: { name: "خير شاهي", desc: "مهلبية أرز باردة مزينة بالفستق واللوز", aliases: ["خير", "مهلبية"] },
      "ur-Latn": { name: "Shahi Kheer", desc: "Pista aur badam wali thandi kheer", aliases: ["kheer", "shahi kheer"] },
    },
  },
  {
    categoryKey: "desserts",
    price: 39000,
    sort_order: 3,
    translations: {
      en: { name: "Gajar Ka Halwa", desc: "Slow-cooked carrot pudding with khoya and nuts", aliases: ["gajar halwa", "halwa", "gajar ka halwa"] },
      ar: { name: "حلوى الجزر", desc: "حلوى الجزر المطهوة باللبن والمكسرات", aliases: ["حلوى الجزر", "حلوى"] },
      "ur-Latn": { name: "Gajar ka Halwa", desc: "Khoya aur meway wala garam gajar halwa", aliases: ["gajar halwa", "halwa", "gajar ka halwa"] },
    },
  },
  {
    categoryKey: "desserts",
    price: 24000,
    sort_order: 4,
    translations: {
      en: { name: "Matka Kulfi", desc: "Traditional creamy pistachio kulfi in clay pot", aliases: ["kulfi", "matka kulfi", "ice cream"] },
      ar: { name: "كولفي فخار", desc: "آيس كريم كولفي تقليدي بالفستق", aliases: ["كولفي", "ايس كريم"] },
      "ur-Latn": { name: "Matka Kulfi", desc: "Matti ke matkay mein thandi pistachio kulfi", aliases: ["kulfi", "matka kulfi", "qulfi"] },
    },
  },

  // 8. Drinks & Chai (4)
  {
    categoryKey: "drinks",
    price: 26000,
    sort_order: 1,
    translations: {
      en: { name: "Mint Margarita", desc: "Chilled blended fresh mint, lemon, and soda", aliases: ["mint margarita", "margarita", "mint"] },
      ar: { name: "مارجريتا بالنعناع", desc: "عصير نعناع وليمون مثلج مع صودا", aliases: ["مارجريتا", "نعناع ليمون"] },
      "ur-Latn": { name: "Mint Margarita", desc: "Podina, leemu aur baraf wala thanda drink", aliases: ["mint margarita", "margarita", "mint"] },
    },
  },
  {
    categoryKey: "drinks",
    price: 32000,
    sort_order: 2,
    translations: {
      en: { name: "Mango Lassi", desc: "Thick yogurt smoothie blended with sweet mango", aliases: ["mango lassi", "lassi", "sweet lassi"] },
      ar: { name: "لاسي بالمانجو", desc: "مشروب زبادي كثيف ممزوج بالمانجو الحلو", aliases: ["لاسي مانجو", "لاسي"] },
      "ur-Latn": { name: "Mango Lassi", desc: "Taaza dahi aur meethay aam ki thandi lassi", aliases: ["mango lassi", "lassi"] },
    },
  },
  {
    categoryKey: "drinks",
    price: 19000,
    sort_order: 3,
    translations: {
      en: { name: "Fresh Lime Soda", desc: "Sparkling soda with fresh lime juice and ice", aliases: ["fresh lime", "lime soda", "lemon soda", "soda"] },
      ar: { name: "صودا ليمون طازج", desc: "مياه غازية مع عصير ليمون طازج وثلج", aliases: ["صودا ليمون", "ليمون"] },
      "ur-Latn": { name: "Fresh Lime Soda", desc: "Taaza leemu aur soda baraf ke sath", aliases: ["fresh lime", "lime soda", "leemu pani"] },
    },
  },
  {
    categoryKey: "drinks",
    price: 22000,
    sort_order: 4,
    translations: {
      en: { name: "Kashmiri Chai", desc: "Pink pistachio milk tea simmered with cardamom", aliases: ["kashmiri chai", "pink tea", "chai", "tea"] },
      ar: { name: "شاي كشميري", desc: "شاي بالحليب والهيل مزين بالفستق", aliases: ["شاي كشميري", "شاي"] },
      "ur-Latn": { name: "Kashmiri Chai", desc: "Pista aur elaichi wali gulabi kashmiri chai", aliases: ["kashmiri chai", "pink chai", "chai"] },
    },
  },
];

// Obviously fake reserved +000 555-01xx phone numbers (never real phone numbers)
export const DEMO_CUSTOMERS: DemoCustomerDef[] = [
  { name: "Demo Customer Ali", phone: "+0005550101", language: "en", last_address: "House 12, Block C, Demo Town" },
  { name: "Demo Customer Sara", phone: "+0005550102", language: "ur-Latn", last_address: "Flat 4B, Sample Residency, Gulberg" },
  { name: "Demo Customer Omar", phone: "+0005550103", language: "ar", last_address: "Villa 8, Model Street, Phase 2" },
  { name: "Demo Customer Hina", phone: "+0005550104", language: "en", last_address: "24-A, Commercial Lane, Demo Sector" },
  { name: "Demo Customer Hamza", phone: "+0005550105", language: "ur-Latn", last_address: "Street 5, Sample Colony, Block K" },
  { name: "Demo Customer Nadia", phone: "+0005550106", language: "en", last_address: "Plot 19, Garden View Apartments" },
  { name: "Demo Customer Tariq", phone: "+0005550107", language: "ar", last_address: "House 77, Canal Road Sample" },
  { name: "Demo Customer Zainab", phone: "+0005550108", language: "ur-Latn", last_address: "Suite 3, Park Avenue, Demo Block" },
  { name: "Demo Customer Bilal", phone: "+0005550109", language: "en", last_address: "House 9, Lane 2, Sample Enclave" },
  { name: "Demo Customer Fatima", phone: "+0005550110", language: "ar", last_address: "Apartment 14, Crescent View" },
  { name: "Demo Customer Usman", phone: "+0005550111", language: "ur-Latn", last_address: "42-B, Main Boulevard Sample" },
  { name: "Demo Customer Maryam", phone: "+0005550112", language: "en", last_address: "House 31, Phase 4 Sample Block" },
];

export function buildDemoOrderSpecs(): DemoOrderSpec[] {
  const specs: DemoOrderSpec[] = [];
  let orderCounter = 2001;

  const pushSpec = (
    daysAgo: number,
    hourOfDay: number,
    minuteOfHour: number,
    customerIndex: number,
    type: OrderType,
    status: OrderStatus,
    payment_method: PaymentMethod,
    payment_status: PaymentStatus,
    hasProof: boolean,
    items: Array<{ itemIndex: number; qty: number }>
  ) => {
    specs.push({
      num: String(orderCounter++),
      customerIndex: customerIndex % DEMO_CUSTOMERS.length,
      type,
      status,
      payment_method,
      payment_status,
      hasProof,
      daysAgo,
      hourOfDay,
      minuteOfHour,
      items,
    });
  };

  // Today (daysAgo = 0): 8 live-looking orders across active statuses so /orders, /kitchen, /delivery are rich
  pushSpec(0, 12, 15, 0, OrderType.delivery, OrderStatus.PENDING, PaymentMethod.cod, PaymentStatus.pending, false, [
    { itemIndex: 4, qty: 2 },
    { itemIndex: 31, qty: 2 },
  ]);
  pushSpec(0, 12, 40, 1, OrderType.delivery, OrderStatus.PENDING, PaymentMethod.online, PaymentStatus.pending_check, true, [
    { itemIndex: 19, qty: 2 },
    { itemIndex: 10, qty: 1 },
  ]);
  pushSpec(0, 13, 5, 2, OrderType.dine_in, OrderStatus.ACCEPTED, PaymentMethod.cod, PaymentStatus.pending, false, [
    { itemIndex: 14, qty: 1 },
    { itemIndex: 24, qty: 3 },
    { itemIndex: 33, qty: 2 },
  ]);
  pushSpec(0, 13, 25, 3, OrderType.delivery, OrderStatus.PREPARING, PaymentMethod.online, PaymentStatus.verified, true, [
    { itemIndex: 13, qty: 1 },
    { itemIndex: 25, qty: 4 },
  ]);
  pushSpec(0, 14, 10, 4, OrderType.delivery, OrderStatus.READY, PaymentMethod.cod, PaymentStatus.pending, false, [
    { itemIndex: 5, qty: 1 },
    { itemIndex: 7, qty: 2 },
    { itemIndex: 32, qty: 2 },
  ]);
  pushSpec(0, 14, 30, 5, OrderType.delivery, OrderStatus.OUT_FOR_DELIVERY, PaymentMethod.cod, PaymentStatus.pending, false, [
    { itemIndex: 17, qty: 1 },
    { itemIndex: 24, qty: 4 },
  ]);
  pushSpec(0, 11, 20, 6, OrderType.delivery, OrderStatus.DELIVERED, PaymentMethod.online, PaymentStatus.verified, true, [
    { itemIndex: 19, qty: 3 },
    { itemIndex: 27, qty: 1 },
  ]);
  pushSpec(0, 11, 45, 7, OrderType.dine_in, OrderStatus.COMPLETED, PaymentMethod.cod, PaymentStatus.verified, false, [
    { itemIndex: 9, qty: 2 },
    { itemIndex: 23, qty: 4 },
    { itemIndex: 34, qty: 2 },
  ]);

  // Days 1..13 (52 historical orders -> 60 total across 14 days)
  const historyTemplates: Array<{
    type: OrderType;
    status: OrderStatus;
    payment_method: PaymentMethod;
    payment_status: PaymentStatus;
    hasProof: boolean;
    items: Array<{ itemIndex: number; qty: number }>;
  }> = [
    {
      type: OrderType.delivery,
      status: OrderStatus.DELIVERED,
      payment_method: PaymentMethod.cod,
      payment_status: PaymentStatus.verified,
      hasProof: false,
      items: [{ itemIndex: 4, qty: 2 }, { itemIndex: 31, qty: 2 }],
    },
    {
      type: OrderType.delivery,
      status: OrderStatus.DELIVERED,
      payment_method: PaymentMethod.online,
      payment_status: PaymentStatus.verified,
      hasProof: true,
      items: [{ itemIndex: 14, qty: 1 }, { itemIndex: 24, qty: 4 }, { itemIndex: 32, qty: 2 }],
    },
    {
      type: OrderType.dine_in,
      status: OrderStatus.COMPLETED,
      payment_method: PaymentMethod.cod,
      payment_status: PaymentStatus.verified,
      hasProof: false,
      items: [{ itemIndex: 19, qty: 2 }, { itemIndex: 11, qty: 1 }, { itemIndex: 28, qty: 1 }],
    },
    {
      type: OrderType.delivery,
      status: OrderStatus.DELIVERED,
      payment_method: PaymentMethod.cod,
      payment_status: PaymentStatus.verified,
      hasProof: false,
      items: [{ itemIndex: 6, qty: 2 }, { itemIndex: 0, qty: 2 }],
    },
    {
      type: OrderType.delivery,
      status: OrderStatus.DELIVERED,
      payment_method: PaymentMethod.online,
      payment_status: PaymentStatus.verified,
      hasProof: true,
      items: [{ itemIndex: 16, qty: 1 }, { itemIndex: 25, qty: 3 }, { itemIndex: 29, qty: 1 }],
    },
    {
      type: OrderType.dine_in,
      status: OrderStatus.COMPLETED,
      payment_method: PaymentMethod.online,
      payment_status: PaymentStatus.verified,
      hasProof: true,
      items: [{ itemIndex: 13, qty: 1 }, { itemIndex: 26, qty: 2 }, { itemIndex: 34, qty: 3 }],
    },
    {
      type: OrderType.delivery,
      status: OrderStatus.CANCELLED,
      payment_method: PaymentMethod.cod,
      payment_status: PaymentStatus.pending,
      hasProof: false,
      items: [{ itemIndex: 20, qty: 1 }, { itemIndex: 8, qty: 2 }],
    },
    {
      type: OrderType.delivery,
      status: OrderStatus.REJECTED,
      payment_method: PaymentMethod.online,
      payment_status: PaymentStatus.not_received,
      hasProof: true,
      items: [{ itemIndex: 15, qty: 1 }, { itemIndex: 23, qty: 4 }],
    },
  ];

  const peakHours = [13, 14, 19, 20, 21, 22];
  for (let day = 1; day <= 13; day++) {
    for (let slot = 0; slot < 4; slot++) {
      const idx = (day * 4 + slot) % historyTemplates.length;
      const tpl = historyTemplates[idx];
      const hour = peakHours[(day + slot) % peakHours.length];
      const minute = (slot * 17 + day * 7) % 60;
      pushSpec(
        day,
        hour,
        minute,
        day + slot,
        tpl.type,
        tpl.status,
        tpl.payment_method,
        tpl.payment_status,
        tpl.hasProof,
        tpl.items
      );
    }
  }

  return specs;
}
