/** Korean educational content for the excavator page. */

export interface PartInfo {
  name: string;
  en: string;
  desc: string;
}

export const PARTS: PartInfo[] = [
  { name: '하부 주행체', en: 'Undercarriage', desc: '두 개의 크롤러(무한궤도)가 차체를 지탱합니다. 넓은 접지 면적 덕분에 무른 땅에서도 가라앉지 않고, 좌우 궤도를 따로 돌려 제자리 회전도 합니다.' },
  { name: '트랙 슈 · 스프로킷 · 아이들러', en: 'Track shoe / Sprocket / Idler', desc: '뒤쪽 스프로킷이 트랙 링크를 맞물려 당기고, 앞쪽 아이들러가 장력을 유지합니다. 롤러는 차체 무게를 슈에 고르게 전달합니다.' },
  { name: '선회 장치', en: 'Swing bearing', desc: '하부와 상부를 잇는 대형 베어링과 유압 모터입니다. 상부 구조 전체가 360° 돌아가므로 주행 방향과 상관없이 작업할 수 있습니다.' },
  { name: '운전실', en: 'Cab', desc: '조종사가 앉는 곳. 낙하물 보호 구조(FOPS)와 전방 시야를 확보하는 유리창, 두 개의 조종 레버가 있습니다.' },
  { name: '엔진 룸 · 펌프', en: 'Engine & pumps', desc: '디젤 엔진이 유압 펌프를 돌립니다. 엔진 회전수가 오르면 펌프 토출 유량이 늘어 작업 장치가 빨라집니다.' },
  { name: '카운터웨이트', en: 'Counterweight', desc: '뒤쪽의 무거운 추. 버킷에 흙을 들어 올릴 때 앞으로 쏠리는 모멘트와 균형을 맞춰 전도를 막습니다.' },
  { name: '붐', en: 'Boom', desc: '상부 구조에 힌지로 연결된 첫 번째 팔. 붐 실린더 2개가 들어 올립니다. 굽은 모양은 깊게 파고 높이 쌓을 수 있게 합니다.' },
  { name: '암(스틱)', en: 'Arm / Stick', desc: '붐 끝에 달린 두 번째 팔. 암 실린더가 당기면(크라우드) 버킷이 장비 쪽으로 오며 흙을 긁어모읍니다.' },
  { name: '버킷', en: 'Bucket', desc: '흙을 파는 삽. 앞쪽 투스(이빨)가 땅을 파고들고, 오므리면(컬) 흙을 담고 펼치면(덤프) 쏟아냅니다.' },
  { name: '유압 실린더', en: 'Hydraulic cylinder', desc: '배럴(몸통) 안에서 피스톤이 오일 압력으로 밀려 로드가 신축합니다. 양 끝 핀이 두 부재를 이어 직선 운동을 관절 회전으로 바꿉니다.' },
  { name: '버킷 링크', en: 'Bucket linkage', desc: '버킷 실린더는 스틱 링크와 버킷 링크로 이루어진 4절 링크를 통해 버킷을 돌립니다. 링크 덕분에 약 180° 가까운 회전과 일정한 힘이 가능합니다.' },
];

export interface HydroStep {
  title: string;
  body: string;
}

export const HYDRO_STEPS: HydroStep[] = [
  { title: '파스칼의 원리', body: '밀폐된 유체의 한 곳에 가한 압력은 모든 방향으로 같게 전달됩니다. 그래서 압력 P는 어디서나 같고, 힘은 피스톤 면적에 비례합니다: F = P × A.' },
  { title: '작은 힘 → 큰 힘', body: '지름 20 mm 피스톤이 만든 압력을 지름 120 mm 피스톤이 받으면 면적비는 36배. 같은 압력이면 힘도 36배가 됩니다. 대신 큰 피스톤은 36분의 1만큼만 움직입니다(일 = 힘 × 거리는 보존).' },
  { title: '유량이 속도를 정한다', body: '실린더 속도 v = Q / A. 펌프가 보내는 유량 Q가 같다면 단면적이 큰 실린더는 힘이 세지만 느립니다. 여러 실린더를 동시에 움직이면 한 펌프의 Q를 나눠 쓰므로 모두 느려집니다.' },
  { title: '압력이 부하를 말한다', body: '버킷의 흙이 늘거나 암을 멀리 뻗으면 붐이 받는 모멘트가 커지고, 같은 힘을 내기 위해 실린더 내부 압력이 올라갑니다. 릴리프 밸브는 설정 압력(약 350 bar)을 넘지 않게 오일을 탱크로 되돌립니다.' },
];

export interface IsoRow {
  stick: string;
  motion: string;
  key: string;
}

export const ISO_ROWS: IsoRow[] = [
  { stick: '왼쪽 레버 ↑ / ↓', motion: '암 밀기(펴기) / 암 당기기(오므리기)', key: 'L / J' },
  { stick: '왼쪽 레버 ← / →', motion: '상부 좌선회 / 우선회', key: 'Q / E' },
  { stick: '오른쪽 레버 ↑ / ↓', motion: '붐 내리기 / 붐 올리기', key: 'K / I' },
  { stick: '오른쪽 레버 ← / →', motion: '버킷 오므리기(컬) / 펼치기(덤프)', key: 'U / O' },
];

export const ISO_NOTE =
  'ISO 패턴은 세계에서 가장 널리 쓰이는 조종 방식입니다. 한 손으로 두 동작을 동시에 섞어 쓰면(예: 왼쪽 레버를 대각선으로) 붐·암·선회가 부드럽게 겹쳐지며, 동시에 쓸수록 펌프 유량이 나뉘어 각 동작이 느려지는 것을 레일의 유량 카드에서 확인해 보세요.';

export const KEY_ROWS: { keys: string; label: string }[] = [
  { keys: 'W / S', label: '전진 / 후진' },
  { keys: 'A / D', label: '좌 / 우 회전 (궤도 차동)' },
  { keys: 'Q / E', label: '상부 좌 / 우 선회' },
  { keys: 'I / K', label: '붐 올림 / 내림' },
  { keys: 'J / L', label: '암 당김 / 밀기' },
  { keys: 'U / O', label: '버킷 오므림 / 펼침' },
  { keys: 'C', label: '카메라 모드 전환' },
  { keys: 'R', label: '전체 초기화' },
  { keys: 'H', label: '키 안내 열기/닫기' },
];

export const MISSION = {
  title: '덤프트럭에 흙 5m³ 싣기',
  target: 5,
  steps: [
    '앞쪽 흙더미에서 붐·암을 내려 버킷 날 끝을 땅속에 넣습니다.',
    '암을 당기며 버킷을 오므리면 흙이 파이고 버킷에 쌓입니다(최대 0.8 m³).',
    '붐을 올려 오른쪽으로 선회하고, 덤프트럭 적재함 위에서 버킷을 펼칩니다.',
    '합계 5 m³가 되면 완료! 엔진 회전수와 동시 조작이 속도에 주는 영향을 관찰해 보세요.',
  ],
};

export const FACTS: string[] = [
  '20톤급 굴착기의 붐 실린더 한 개는 지름 약 120 mm. 압력 250 bar이면 한 개가 약 280 kN(약 28톤중)의 힘을 냅니다.',
  '굴착기가 땅을 파는 힘은 대부분 암 실린더와 버킷 실린더의 합성입니다. 붐은 위치를 잡는 역할이 큽니다.',
  '조종 레버는 유압 파일럿 밸브를 열 뿐입니다. 실제 큰 유량은 메인 컨트롤 밸브(MCV)가 실린더 방향으로 분배합니다.',
];
