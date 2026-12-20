-- 스테이션 호텔 정보. 내용은 사내 자료라 공개 저장소에 두지 않고 DB 에만 넣는다(2026-12-20).
CREATE TABLE IF NOT EXISTS hotels (
  code TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
