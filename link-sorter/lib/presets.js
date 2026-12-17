// 맞는 폴더가 없을 때 새로 만들 수 있는 주제 목록.
// AI에게 폴더 이름을 자유롭게 짓게 하면 "요리/레시피/음식"처럼 중복되므로 이 목록에서만 고르게 한다.
export const PRESETS = [
  { name: "맛집", aliases: ["음식점", "식당", "restaurants"], desc: "restaurants and places to eat", keys: ["맛집", "횟집", "국밥집", "음식점", "restaurant"], hosts: ["diningcode.com", "siksinhot.com", "catchtable.co.kr", "tabling.co.kr", "mangoplate.com"] },
  { name: "카페", aliases: ["cafes", "cafe"], desc: "cafes and coffee shops", keys: ["카페", "디저트", "cafe"], hosts: [] },
  { name: "레시피", aliases: ["요리", "recipes", "cooking"], desc: "how to cook a dish", keys: ["레시피", "만드는 법", "만들기", "에어프라이어", "recipe"], hosts: ["10000recipe.com"] },
  { name: "여행", aliases: ["travel", "trip"], desc: "destinations, sights, itineraries, flights", keys: ["여행", "가볼만한", "가볼 만한", "항공권", "관광", "travel", "itinerary"], hosts: ["visitkorea.or.kr", "skyscanner.co.kr", "myrealtrip.com"] },
  { name: "숙소", aliases: ["호텔", "accommodation", "hotels"], desc: "hotels, pensions and places to stay", keys: ["숙소", "호텔", "펜션", "리조트", "hotel"], hosts: ["airbnb.co.kr", "airbnb.com", "agoda.com", "booking.com"] },
  { name: "쇼핑", aliases: ["shopping"], desc: "products to buy: recommendations, reviews, price comparisons, sales of any item", keys: ["최저가", "할인", "세일", "구매", "직구", "가성비", "쇼핑", "deals"], hosts: ["coupang.com", "11st.co.kr", "gmarket.co.kr", "ssg.com", "danawa.com", "musinsa.com", "29cm.co.kr", "ohou.se", "smartstore.naver.com", "shopping.naver.com", "amazon.com", "aliexpress.com"] },
  { name: "개발", aliases: ["dev", "development", "프로그래밍", "programming"], desc: "programming and software engineering", keys: ["개발자", "자바스크립트", "파이썬", "리액트", "코딩", "도커", "javascript", "python", "react", "api", "css"], hosts: ["github.com", "stackoverflow.com", "developer.mozilla.org", "npmjs.com", "velog.io"] },
  { name: "AI", aliases: ["인공지능"], desc: "artificial intelligence tools and models", keys: ["인공지능", "chatgpt", "claude", "gemini", "llm", "ai"], hosts: ["claude.ai", "chatgpt.com", "huggingface.co", "openai.com", "anthropic.com"] },
  { name: "디자인", aliases: ["design"], desc: "graphic, UI and UX design", keys: ["디자인", "피그마", "폰트", "figma", "design"], hosts: ["figma.com", "dribbble.com", "behance.net"] },
  { name: "업무·커리어", aliases: ["업무", "커리어", "채용", "work", "career", "jobs"], desc: "work skills, product planning, marketing, startups, job postings", keys: ["채용", "이력서", "기획", "마케팅", "창업", "스타트업", "면접"], hosts: ["wanted.co.kr", "saramin.co.kr", "jobkorea.co.kr", "linkedin.com", "notion.so"] },
  { name: "금융", aliases: ["재테크", "투자", "finance"], desc: "money, stocks, tax, loans, savings", keys: ["주식", "etf", "대출", "금리", "연말정산", "환급", "세금", "적금", "stocks"], hosts: ["finance.naver.com", "banksalad.com", "investing.com"] },
  { name: "부동산", aliases: ["real estate"], desc: "real estate, housing and rent", keys: ["부동산", "청약", "전세", "월세", "아파트"], hosts: ["land.naver.com", "zigbang.com", "hogangnono.com"] },
  { name: "건강·운동", aliases: ["건강", "운동", "health", "fitness"], desc: "health, medical information, exercise", keys: ["건강", "운동", "스트레칭", "증상", "통증", "영양제", "다이어트", "health", "workout"], hosts: [] },
  { name: "육아", aliases: ["parenting"], desc: "babies, children and parenting", keys: ["육아", "이유식", "아기", "돌아기", "어린이집"], hosts: [] },
  { name: "반려동물", aliases: ["pets"], desc: "dogs, cats and other pets", keys: ["강아지", "고양이", "반려", "댕댕이"], hosts: [] },
  { name: "뉴스", aliases: ["news"], desc: "news reports on politics, society, the economy or weather", keys: ["속보", "국회", "특보", "news"], hosts: ["yna.co.kr", "news.naver.com", "news.kbs.co.kr"] },
  { name: "엔터테인먼트", aliases: ["영화", "음악", "영상", "entertainment"], desc: "movies, TV, music, webtoons", keys: ["영화", "드라마", "뮤직비디오", "예고편", "넷플릭스", "웹툰", "movie"], hosts: ["netflix.com", "comic.naver.com", "spotify.com"] },
  { name: "게임", aliases: ["games", "game"], desc: "video games", keys: ["게임", "공략", "티어표", "game"], hosts: ["inven.co.kr", "steampowered.com", "op.gg"] },
  { name: "학습", aliases: ["공부", "교육", "learning", "education", "study"], desc: "courses, language learning, exams, study", keys: ["강의", "영어 공부", "자격증", "토익", "시험", "course"], hosts: ["inflearn.com", "coursera.org", "udemy.com"] },
];
