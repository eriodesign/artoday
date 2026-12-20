-- The feed only needs preview_json. The snapshot and original media are never returned by the feed.
CREATE TABLE IF NOT EXISTS ai_community_posts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  author_id BIGINT UNSIGNED NULL,
  source ENUM('user','system') NOT NULL,
  title VARCHAR(100) NOT NULL,
  body TEXT NOT NULL,
  link VARCHAR(1024) NOT NULL DEFAULT '',
  translations JSON NULL,
  example_app VARCHAR(64) NULL UNIQUE,
  kind ENUM('image','video','text') NOT NULL,
  preview_json JSON NOT NULL,
  access_mode ENUM('reference','free','paid') NOT NULL DEFAULT 'reference',
  price INT UNSIGNED NOT NULL DEFAULT 0,
  element_count INT UNSIGNED NOT NULL DEFAULT 0,
  media_count INT UNSIGNED NOT NULL DEFAULT 0,
  canvas_json LONGTEXT NULL,
  canvas_width INT NULL,
  canvas_height INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  removed_at DATETIME NULL,
  KEY feed (removed_at, id),
  KEY by_author (author_id, removed_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Pin immutable storage objects independently of the author's asset rows.
CREATE TABLE IF NOT EXISTS ai_community_assets (
  post_id BIGINT UNSIGNED NOT NULL,
  url VARCHAR(500) NOT NULL,
  type VARCHAR(16) NOT NULL,
  filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(100) NULL,
  file_size BIGINT UNSIGNED NOT NULL,
  width INT NULL, height INT NULL, duration INT NULL,
  PRIMARY KEY(post_id, url),
  KEY by_url (url)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS ai_community_saves (
  user_id BIGINT UNSIGNED NOT NULL,
  post_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (user_id, post_id),
  KEY by_post (post_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_community_remixes (
  user_id BIGINT UNSIGNED NOT NULL,
  post_id BIGINT UNSIGNED NOT NULL,
  project_id BIGINT UNSIGNED NOT NULL,
  charged INT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, post_id),
  KEY by_post (post_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Editorial references from Artoday's own gallery. No synthetic engagement or purchase history.
INSERT IGNORE INTO ai_community_posts (source, title, body, example_app, translations, kind, preview_json) VALUES
('system','一杯咖啡的三镜分镜','先交代人物，再靠近注水动作，最后俯拍成品。绿色杯子串起三个镜头。','story_frames',
 '{"en":{"title":"Coffee in three shots","body":"Introduce the barista, move in on the pour, then show the finished coffee from above. The green cup ties the shots together."},"ja":{"title":"コーヒーを描く3カット","body":"店員の姿から注ぐ手元に寄り、最後は真上からコーヒーを映します。緑のカップが3つのカットをつなぎます。"},"ko":{"title":"커피 한 잔을 담은 세 장면","body":"바리스타를 먼저 보여 주고 커피를 따르는 순간을 가까이 담은 뒤 완성된 커피를 위에서 찍습니다. 초록색 잔으로 세 장면을 연결합니다."},"es":{"title":"Un café en tres planos","body":"Presenta al barista, acércate al chorro de café y termina con una toma cenital. La taza verde une los tres planos."},"fr":{"title":"Un café en trois plans","body":"Montrez le barista, cadrez de près le café qui coule, puis filmez la tasse pleine de dessus. La tasse verte relie les trois plans."},"de":{"title":"Ein Kaffee in drei Einstellungen","body":"Zeige erst den Barista, dann das Eingießen aus der Nähe und zum Schluss den Kaffee von oben. Die grüne Tasse verbindet alle drei Bilder."}}',
 'image',JSON_ARRAY(JSON_OBJECT('type','image','url','/market/story_frames-example.webp'))),
('system','一盏灯，两种材质','固定机位和光源，对比亮面烤漆和拉丝金属的反光。','material_study',
 '{"en":{"title":"One lamp, two finishes","body":"Keep the camera and lighting fixed to compare reflections on glossy lacquer and brushed metal."},"ja":{"title":"一つの照明、二つの質感","body":"カメラと光源の位置を固定し、光沢のある塗装とヘアライン仕上げの金属で反射の違いを見せます。"},"ko":{"title":"조명 하나에 두 가지 마감","body":"카메라와 광원을 고정하고 유광 페인트와 헤어라인 금속의 반사광을 비교합니다."},"es":{"title":"Una lámpara, dos acabados","body":"Mantén fijas la cámara y la luz para comparar los reflejos de la laca brillante y el metal cepillado."},"fr":{"title":"Une lampe, deux finitions","body":"Gardez la caméra et la lumière en place pour comparer les reflets de la laque brillante et du métal brossé."},"de":{"title":"Eine Lampe, zwei Oberflächen","body":"Vergleiche die Reflexionen auf Glanzlack und gebürstetem Metall bei gleicher Kameraposition und Beleuchtung."}}',
 'image',JSON_ARRAY(JSON_OBJECT('type','image','url','/market/material_study-example.webp'))),
('system','耳机的街拍视角','用近景自拍展示佩戴效果，让背景里的街道交代使用场景。','buyer_show',
 '{"en":{"title":"Headphones out on the street","body":"Use a close selfie to show the fit. Keep the street in the background to show where the headphones get used."},"ja":{"title":"街角で見せるヘッドホン","body":"近くからの自撮りで装着感を見せ、背景の街並みで使用シーンを伝えます。"},"ko":{"title":"거리에서 담은 헤드폰","body":"가까이서 찍은 셀카로 착용감을 보여 주고 배경에 거리를 담아 일상적인 사용 장면을 연출합니다."},"es":{"title":"Auriculares a pie de calle","body":"Muestra cómo quedan los auriculares con un selfi de cerca. La calle de fondo sitúa el producto en su uso cotidiano."},"fr":{"title":"Un casque en pleine rue","body":"Prenez un selfie en gros plan pour montrer le casque porté. La rue en arrière-plan le situe dans un usage quotidien."},"de":{"title":"Kopfhörer im Straßenbild","body":"Ein Selfie aus der Nähe zeigt den Sitz des Kopfhörers. Die Straße im Hintergrund zeigt ihn im Alltag."}}',
 'image',JSON_ARRAY(JSON_OBJECT('type','image','url','/market/buyer_show-example.webp'))),
('system','冰蓝相机的同色主图','背景沿用机身的浅蓝色，让黑色镜头成为视觉焦点。','product_main',
 '{"en":{"title":"An ice-blue camera, tone on tone","body":"Match the pale blue backdrop to the camera body so the black lens draws the eye."},"ja":{"title":"アイスブルーの同系色で撮るカメラ","body":"背景をボディと同じ淡い青にそろえ、黒いレンズに視線を集めます。"},"ko":{"title":"아이스 블루로 통일한 카메라 사진","body":"배경을 카메라 본체와 같은 옅은 파란색으로 맞춰 검은색 렌즈에 시선이 머물게 합니다."},"es":{"title":"Cámara en tonos azul hielo","body":"Usa el mismo azul claro para el fondo y el cuerpo de la cámara para destacar el objetivo negro."},"fr":{"title":"Un appareil photo ton sur ton","body":"Reprenez le bleu clair du boîtier pour le fond afin de faire ressortir l’objectif noir."},"de":{"title":"Eisblaue Kamera Ton in Ton","body":"Greife das Hellblau des Gehäuses im Hintergrund auf, damit das schwarze Objektiv ins Auge fällt."}}',
 'image',JSON_ARRAY(JSON_OBJECT('type','image','url','/market/product_main-example.webp'))),
('system','把甜筒做成贴纸','保留冰淇淋的旋纹和樱桃，用白色描边把轮廓从背景中分离出来。','sticker_studio',
 '{"en":{"title":"From ice cream cone to sticker","body":"Keep the swirl and the cherry. Add a white outline to lift the silhouette off the background."},"ja":{"title":"ソフトクリームをステッカーに","body":"クリームの渦とチェリーを残し、白い縁取りで背景から輪郭を浮かび上がらせます。"},"ko":{"title":"아이스크림 콘을 스티커로","body":"아이스크림의 나선 무늬와 체리는 살리고 흰색 테두리로 배경과 구분합니다."},"es":{"title":"De cucurucho a pegatina","body":"Conserva la espiral del helado y la cereza. Traza un borde blanco para separar la silueta del fondo."},"fr":{"title":"Du cornet de glace à l’autocollant","body":"Gardez la spirale de la glace et la cerise. Un liseré blanc détache la silhouette du fond."},"de":{"title":"Von der Eistüte zum Sticker","body":"Lass die Spirale und die Kirsche stehen. Eine weiße Kontur hebt die Form vom Hintergrund ab."}}',
 'image',JSON_ARRAY(JSON_OBJECT('type','image','url','/market/sticker_studio-example.webp'))),
('system','盐湖上的水晶拱桥','让小船落在倒影的中轴线上，用尺度反差突出悬浮的水晶。','text_to_image',
 '{"en":{"title":"A crystal arch above a salt lake","body":"Center a tiny boat in the reflection to show the scale of the floating crystal."},"ja":{"title":"塩湖に浮かぶ水晶のアーチ","body":"水面に映るアーチの中央に小舟を置き、浮かぶ水晶の大きさを際立たせます。"},"ko":{"title":"소금 호수 위의 크리스털 아치","body":"반사된 풍경의 중심에 작은 배를 놓아 공중에 떠 있는 크리스털의 크기를 강조합니다."},"es":{"title":"Un arco de cristal sobre el lago salado","body":"Coloca una barca diminuta en el centro del reflejo para destacar el tamaño del cristal flotante."},"fr":{"title":"Une arche de cristal sur un lac salé","body":"Placez une petite barque au centre du reflet pour donner la mesure du cristal en suspension."},"de":{"title":"Kristallbogen über dem Salzsee","body":"Platziere ein kleines Boot in der Mitte der Spiegelung, um die Größe des schwebenden Kristalls zu zeigen."}}',
 'image',JSON_ARRAY(JSON_OBJECT('type','image','url','/market/text_to_image-example.webp'))),
('system','走进光里的秋装','用斜照的日光勾勒外套轮廓，迈步时拍出裤腿的垂感。','garment_visual',
 '{"en":{"title":"Autumn layers in the light","body":"Use angled sunlight to trace the jacket and capture the drape of the trousers mid-stride."},"ja":{"title":"光の中を歩く秋の装い","body":"斜めに差す日光でジャケットの輪郭を描き、歩き出す瞬間にパンツの落ち感を捉えます。"},"ko":{"title":"햇살 속 가을 스타일","body":"비스듬히 비치는 햇살로 재킷의 윤곽을 살리고 걸음을 옮길 때 자연스럽게 흐르는 바지를 담습니다."},"es":{"title":"Moda de otoño a contraluz","body":"Perfila la chaqueta con luz solar oblicua y capta la caída del pantalón en pleno paso."},"fr":{"title":"Tenue d’automne dans la lumière","body":"Dessinez les contours de la veste avec une lumière rasante et saisissez le tombé du pantalon en pleine marche."},"de":{"title":"Herbstmode im Streiflicht","body":"Nutze schräges Sonnenlicht für die Kontur der Jacke und zeige beim Gehen, wie die Hose fällt."}}',
 'image',JSON_ARRAY(JSON_OBJECT('type','image','url','/market/garment_visual-example.webp'))),
('system','琥珀色精华的光影海报','用薄纱柔化直射光，瓶身透出的暖光和墙上的水纹呼应。','product_poster',
 '{"en":{"title":"Light and shadow on amber serum","body":"Soften direct sunlight with sheer fabric. Echo the warm glow of the bottle in the ripples of light on the wall."},"ja":{"title":"琥珀色の美容液と光のポスター","body":"薄い布で直射光を和らげ、ボトルを透かす暖かな光と壁の波紋を響かせます。"},"ko":{"title":"호박빛 세럼의 빛과 그림자","body":"얇은 천으로 직사광을 부드럽게 만들고 병을 통과한 따뜻한 빛과 벽에 비친 물결을 어우러지게 합니다."},"es":{"title":"Luz y sombra sobre un sérum ámbar","body":"Suaviza la luz directa con una tela fina. Repite el brillo cálido del frasco en los reflejos ondulados de la pared."},"fr":{"title":"Jeu de lumière sur un sérum ambré","body":"Tamisez la lumière directe avec un voile. Faites écho à la lueur chaude du flacon avec des reflets ondulés sur le mur."},"de":{"title":"Licht und Schatten auf bernsteinfarbenem Serum","body":"Mildere direktes Licht mit einem feinen Tuch. Lass das warme Leuchten der Flasche in den Lichtwellen an der Wand wiederkehren."}}',
 'image',JSON_ARRAY(JSON_OBJECT('type','image','url','/market/product_poster-example.webp')));
