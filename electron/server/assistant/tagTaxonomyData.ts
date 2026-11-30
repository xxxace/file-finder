/**
 * 类型（genre）词表 · 数据文件 —— **自动生成，别手改正文**
 *
 * 来源：JavSP（https://github.com/Yuukiy/JavSP，GPL-3.0）的
 *       `data/genre_javbus.csv`（7 列）与 `data/genre_javdb.csv`（6 列）。
 *       取 `translate` 作概念 key，并把**同一个概念的多种写法**各收一行：
 *       javbus 收 zh_tw / ja / en，javdb 收 zh_tw / en。
 *
 * 为什么要收多语言：站点的界面语言是会变的（`locale=en` 是显式要求），
 *       而 `keyOf` 是**精确查表** —— 只收中文时，切到英文界面后一条都查不到，
 *       类型会被整条丢弃（2026-11-29 的教训：562 行 javdb 全部失配）。
 *       一词多写法收全之后，不管站点吐哪种语言都能落到同一个概念。
 *
 * 为什么打包成 .ts 字面量而不是留 .csv 读盘：打包后 .csv 会进 asar，
 *       运行时按相对路径 `fs.readFile` 会 ENOENT（ffmpeg 踩过同一个坑）。
 * 更新方法：重下两个 csv → 按上面规则展开 → 去重（同站同名只留第一条）→ 替换正文。
 * ⚠️ 这是**词表**不是作品数据：不含番号/演员/作品名，脱敏无涉。
 */
export const TAG_TAXONOMY_TSV = String.raw`
javbus	69	69
javbus	シックスナイン	69
javbus	1080p	1080p
javbus	10代	10代
javbus	10枚組	10碟套装
javbus	Ten Clips	10碟套装
javbus	16時間以上作品	16小时以上作品
javbus	More Than 16 Hours Of Footage	16小时以上作品
javbus	3D	3D
javbus	4K	4K
javbus	4小時以上作品	4小时以上作品
javbus	4時間以上作品	4小时以上作品
javbus	Over 4 Hours	4小时以上作品
javbus	60fps	60fps
javbus	AV OPEN 2014 スーパーヘビー	AV OPEN 2014 スーパーヘビー
javbus	AV OPEN 2014 ヘビー級	AV OPEN 2014 ヘビー級
javbus	AV OPEN 2014 ミドル級	AV OPEN 2014 ミドル級
javbus	AV OPEN 2015 SM/ハード部門	AV OPEN 2015 SM/ハード部門
javbus	AV OPEN 2015 S&M/Hardcore Division	AV OPEN 2015 SM/ハード部門
javbus	AV OPEN 2015 マニア/フェチ部門	AV OPEN 2015 マニア/フェチ部門
javbus	AV OPEN 2015 Kink/Fetish Division	AV OPEN 2015 マニア/フェチ部門
javbus	AV OPEN 2015 女優部門	AV OPEN 2015 女優部門
javbus	AV OPEN 2015 Porn Star Division	AV OPEN 2015 女優部門
javbus	AV OPEN 2015 企画部門	AV OPEN 2015 企画部門
javbus	AV OPEN 2015 Variety Show Division	AV OPEN 2015 企画部門
javbus	AV OPEN 2015 熟女部門	AV OPEN 2015 熟女部門
javbus	AV OPEN 2015 Cougar Division	AV OPEN 2015 熟女部門
javbus	AV OPEN 2015 素人部門	AV OPEN 2015 素人部門
javbus	AV OPEN 2015 Amateur Division	AV OPEN 2015 素人部門
javbus	AV OPEN 2015 乙女部門	AV OPEN 2015 乙女部門
javbus	AV OPEN 2015 Virgin Division	AV OPEN 2015 乙女部門
javbus	AVOPEN2016ドラマ・ドキュメンタリー部門	AVOPEN2016ドラマ・ドキュメンタリー部門
javbus	AVOPEN2016ハード部門	AVOPEN2016ハード部門
javbus	AV OPEN 2016 S&M/Hardcore Division	AVOPEN2016ハード部門
javbus	AVOPEN2016バラエティ部門	AVOPEN2016バラエティ部門
javbus	AVOPEN2016マニア・フェチ部門	AVOPEN2016マニア・フェチ部門
javbus	AVOPEN2016女優部門	AVOPEN2016女優部門
javbus	AV OPEN 2016 Porn Star Division	AVOPEN2016女優部門
javbus	AVOPEN2016企画部門	AVOPEN2016企画部門
javbus	AV OPEN 2016 Variety Show Division	AVOPEN2016企画部門
javbus	AVOPEN2016人妻・熟女部門	AVOPEN2016人妻・熟女部門
javbus	AV OPEN 2016 Kink/Fetish Division	AVOPEN2016人妻・熟女部門
javbus	AVOPEN2016素人部門	AVOPEN2016素人部門
javbus	AV OPEN 2016 Amateur Division	AVOPEN2016素人部門
javbus	AVOPEN2016乙女部門	AVOPEN2016乙女部門
javbus	AV OPEN 2016 Virgin Division	AVOPEN2016乙女部門
javbus	AV女優	AV女優
javbus	C罩杯	C罩杯
javbus	Cカップ	C罩杯
javbus	DMM獨家	DMM獨家
javbus	独占配信	DMM獨家
javbus	DMM Exclusive	DMM獨家
javbus	DMM專屬	DMM專屬
javbus	DMM配信限定	DMM專屬
javbus	Don Cipote's choice	Don Cipote's choice
javbus	DVD多士爐	DVD多士爐
javbus	DVDトースター	DVD多士爐
javbus	DVD Toaster	DVD多士爐
javbus	D罩杯	D罩杯
javbus	Dカップ	D罩杯
javbus	E罩杯	E罩杯
javbus	Eカップ	E罩杯
javbus	F罩杯	F罩杯
javbus	Fカップ	F罩杯
javbus	G罩杯	G罩杯
javbus	Gカップ	G罩杯
javbus	H罩杯	H罩杯
javbus	Hカップ	H罩杯
javbus	I罩杯	I罩杯
javbus	Iカップ	I罩杯
javbus	KTV	KTV
javbus	カラオケルーム	KTV
javbus	Karaoke room	KTV
javbus	M男	M男
javbus	Masochist Man	M男
javbus	M女	M女
javbus	OL	OL
javbus	Office Lady	OL
javbus	R-15	R-15
javbus	R-18	R-18
javbus	Restricted to Under	R-18
javbus	SM	SM
javbus	BDSM	SM
javbus	S級女優	S級女優
javbus	超有名S級女優	S級女優
javbus	Famous Names	S級女優
javbus	VIP	VIP
javbus	VR	VR
javbus	VR専用	VR
javbus	Vシネマ	非戏院首映
javbus	アクション	特摄片
javbus	Action	特摄片
javbus	アクメ・オーガズム	绝顶高潮
javbus	アスリート	运动员
javbus	アニメ	日漫
javbus	Anime	日漫
javbus	イメージビデオ（男性）	イメージビデオ（男性）
javbus	Pretty Boy	イメージビデオ（男性）
javbus	エマニエル	エマニエル
javbus	エロス	爱的感觉
javbus	オタク	御宅族
javbus	オナサポ	手淫
javbus	お風呂	浴室
javbus	お婆ちゃん	外婆
javbus	お爺ちゃん	爷爷
javbus	キス・接吻	接吻
javbus	Kiss Kiss	接吻
javbus	コミック雑誌	漫画杂志
javbus	サイコ・スリラー	心理惊悚片
javbus	サンプル動画	示例影片
javbus	スパンキング	打屁股
javbus	スマホ専用縦動画	手机视频
javbus	Special Smartphone Vertical Video	手机视频
javbus	スワッピング・夫婦交換	交换伴侣
javbus	セクシー	性感
javbus	セレブ	名流
javbus	チアガール	啦啦队女孩
javbus	ディルド	假阳具
javbus	デート	约会
javbus	デカチン・巨根	巨根
javbus	Huge Dick - Large Dick	巨根
javbus	ノーパン	不穿内裤
javbus	ノーブラ	不戴胸罩
javbus	ハーレム	后宫
javbus	ハイクオリティVR	高品质VR
javbus	バック	后入式
javbus	ビジネススーツ	职业装
javbus	ビッチ	bitch
javbus	ファン感謝・訪問	感谢祭
javbus	Fan Appreciation/ Home Visit	感谢祭
javbus	ブルマ	ブルマ
javbus	ヘルス・ソープ	保健皂
javbus	ボーイズラブ	耽美
javbus	BL	耽美
javbus	ホテル	旅馆
javbus	ママ友	妈妈的朋友
javbus	ヨガ	瑜伽
javbus	ラブコメ	爱情喜剧
javbus	愛情旅館	愛情旅館
javbus	ラブホ	愛情旅館
javbus	按摩	按摩
javbus	マッサージ	按摩
javbus	Massage	按摩
javbus	按摩棒	按摩棒
javbus	バイブ	按摩棒
javbus	Vibrator	按摩棒
javbus	白領	白領
javbus	白目・失神	白眼失神
javbus	白人	白人
javbus	白人女優	白人
javbus	Caucasian Actress	白人
javbus	洋物	白人
javbus	Western	白人
javbus	白天	白天
javbus	昼間	白天
javbus	伴侶	伴侣
javbus	コンパニオン	伴侣
javbus	Hostess	伴侣
javbus	辦公室	辦公室
javbus	オフィス	辦公室
javbus	office	辦公室
javbus	綁縛	綁縛
javbus	縄	綁縛
javbus	薄馬賽克	薄码
javbus	ギリモザ	薄码
javbus	Minimal Mosaic	薄码
javbus	保健室	保健室
javbus	保守	保守
javbus	清楚	保守
javbus	暴露	暴露
javbus	爆乳	爆乳
javbus	鼻フック	鼻夹
javbus	比基尼	比基尼
javbus	ビキニ	比基尼
javbus	鞭打	鞭打
javbus	鞭	鞭打
javbus	便利店	便利店
javbus	コンビニ	便利店
javbus	變態	變態
javbus	変態	變態
javbus	變態遊戲	變態遊戲
javbus	変態プレイ	變態遊戲
javbus	變性者	变性人
javbus	ニューハーフ	变性人
javbus	Transsexual	变性人
javbus	別墅	別墅
javbus	別荘	別墅
javbus	病院・クリニック	医院・诊所
javbus	播音員	播音員
javbus	キャスター・女子アナ等	播音員
javbus	announcer	播音員
javbus	不穿內褲	不穿內褲
javbus	不戴胸罩	不戴胸罩
javbus	不忠	不忠
javbus	不倫・浮気	不忠
javbus	部活・マネージャー	社团经理
javbus	部下・同僚	部下・同僚
javbus	踩踏	踩踏
javbus	踏みつけ	踩踏
javbus	殘忍畫面	残忍画面
javbus	残虐表現	残忍画面
javbus	Cruelty	残忍画面
javbus	側位內射	側位內射
javbus	側位中出し	側位內射
javbus	creampie-duck neck	側位內射
javbus	廁所	廁所
javbus	トイレ	廁所
javbus	插兩根	插兩根
javbus	マンコ2本挿し	插兩根
javbus	two cocks in one pussy	插兩根
javbus	插入異物	插入异物
javbus	異物挿入	插入异物
javbus	Object Insertion	插入异物
javbus	長發	長發
javbus	黒髪ロング	長發
javbus	超VIP	超VIP
javbus	超級女英雄	超级女英雄
javbus	変身ヒロイン	超级女英雄
javbus	Super Heroine	超级女英雄
javbus	超乳	超乳
javbus	Huge Tits	超乳
javbus	潮吹	潮吹
javbus	潮吹き	潮吹
javbus	Squirting	潮吹
javbus	Shiofuki	潮吹
javbus	車	車
javbus	車內	車內
javbus	車内	車內
javbus	車掌小姐	车掌小姐
javbus	バスガイド	车掌小姐
javbus	Bus Tour Guide	车掌小姐
javbus	車震	車震
javbus	カーセックス	車震
javbus	扯破連褲襪	扯破連褲襪
javbus	パンスト破き・切り	扯破連褲襪
javbus	tearing pantyhose	扯破連褲襪
javbus	成熟的女人	熟女
javbus	熟女	熟女
javbus	Mature Woman	熟女
javbus	痴女	痴女
javbus	Lust woman	痴女
javbus	出差	出差
javbus	出張	出差
javbus	出軌	出轨
javbus	寝取り・寝取られ	出轨
javbus	Cheating Wife	出轨
javbus	廚房	廚房
javbus	キッチン	廚房
javbus	處男	处男
javbus	童貞	处男
javbus	Cherry Boy	处男
javbus	處女	处女
javbus	処女	处女
javbus	Virgin	处女
javbus	處女作	處女作
javbus	初登場	處女作
javbus	觸手	触手
javbus	触手	触手
javbus	Tentacle	触手
javbus	床	床
javbus	ベッド	床
javbus	粗暴	粗暴
javbus	鬼畜	粗暴
javbus	Rough Sex	粗暴
javbus	催眠	催眠
javbus	催眠・洗脳	催眠
javbus	Hypnotism	催眠
javbus	搭訕	搭訕
javbus	ナンパ	搭訕
javbus	打底褲	打底褲
javbus	レギンス	打底褲
javbus	打飛機	打飛機
javbus	ハード系	打飛機
javbus	打屁股	打屁股
javbus	love-spanking	打屁股
javbus	打手槍	打手枪
javbus	手コキ	打手枪
javbus	Handjob	打手枪
javbus	打樁機	打樁機
javbus	マングリ返し	打樁機
javbus	大便	大便
javbus	うんち	大便
javbus	大街	大街
javbus	街中	大街
javbus	大量潮吹	大量潮吹
javbus	大量潮吹き	大量潮吹
javbus	大學生	大學生
javbus	大学生	大學生
javbus	大衣	大衣
javbus	コート	大衣
javbus	大陰蒂	大陰蒂
javbus	巨大クリ	大陰蒂
javbus	單體作品	单体作品
javbus	単体作品	单体作品
javbus	Featured Actress	单体作品
javbus	蕩婦	荡妇
javbus	Slut	荡妇
javbus	倒追	倒追
javbus	逆ナン	倒追
javbus	Reverse Pick Up	倒追
javbus	地下室	地下室
javbus	Basement	地下室
javbus	第一人稱攝影	第一人称摄影
javbus	ハメ撮り	第一人称摄影
javbus	POV	第一人称摄影
javbus	第一視角	第一視角
javbus	Fucking holding Camera	第一視角
javbus	店員	店員
javbus	電動按摩器	電動按摩器
javbus	電マ	電動按摩器
javbus	電動陽具	電動陽具
javbus	ローター	電動陽具
javbus	電話	電話
javbus	テレフォンセックス	電話
javbus	電梯	電梯
javbus	エレベーター	電梯
javbus	電鑽	電鑽
javbus	電気ドリル	電鑽
javbus	Electric drill	電鑽
javbus	調教	調教
javbus	丁字褲	丁字褲
javbus	Tバック、まんぐり返し	丁字褲
javbus	動画	動画
javbus	動畫人物	动画人物
javbus	アニメキャラクター	动画人物
javbus	Anime Character	动画人物
javbus	動漫	動漫
javbus	獨立製作	独立制作
javbus	インディーズ	独立制作
javbus	Independent	独立制作
javbus	獨佔動畫	獨佔動畫
javbus	独占動画	獨佔動畫
javbus	堵嘴·喜劇	堵嘴·喜剧
javbus	ギャグ・コメディ	堵嘴·喜剧
javbus	Gag·Comedy	堵嘴·喜剧
javbus	短褲	短褲
javbus	短パン	短褲
javbus	多P	多P
javbus	3P・4P	多P
javbus	Threesome / Foursome	多P
javbus	３P	多P
javbus	多毛	多毛
javbus	毛深い	多毛
javbus	多人口交	多人口交
javbus	Ｗフェラ	多人口交
javbus	惡作劇	恶作剧
javbus	イタズラ	恶作剧
javbus	Pranks	恶作剧
javbus	ドッキリ	惡作劇
javbus	兒子	兒子
javbus	息子	兒子
javbus	二穴同入	二穴同入
javbus	アナルマンコ同時挿入	二穴同入
javbus	two-hole insertion	二穴同入
javbus	翻白眼	翻白眼
javbus	白目剥き	翻白眼
javbus	Swoon white of eyes	翻白眼
javbus	煩惱	煩惱
javbus	悩み	煩惱
javbus	房間	房間
javbus	部屋	房間
javbus	訪問	訪問
javbus	放尿	放尿
javbus	Urination	放尿
javbus	放置	放置
javbus	糞便	粪便
javbus	スカトロ	粪便
javbus	Scat	粪便
javbus	風格出眾	風格出眾
javbus	スタイル抜群	風格出眾
javbus	豐滿	豐滿
javbus	ぽっちゃり	豐滿
javbus	夫婦	夫婦
javbus	服侍	服侍
javbus	奉仕	服侍
javbus	服務生	服务生
javbus	ウェイトレス	服务生
javbus	Waitress	服务生
javbus	福袋	福袋
javbus	附近	附近
javbus	近所	附近
javbus	複刻版	重制版
javbus	復刻	重制版
javbus	Reprint	重制版
javbus	覆面・マスク	蒙面
javbus	肛交	肛交
javbus	アナル	肛交
javbus	Anal	肛交
javbus	アナルバック	肛交
javbus	肛門	肛門
javbus	肛内中出	肛内中出
javbus	アナルセックス	肛内中出
javbus	AF	肛内中出
javbus	肛射	肛射
javbus	アナル中出し	肛射
javbus	Anal Creampie	肛射
javbus	高	高
javbus	長身	高
javbus	Tall Girl	高
javbus	高潮	高潮
javbus	アクメ	高潮
javbus	高個子	高個子
javbus	高畫質	高畫質
javbus	ハイビジョン	高畫質
javbus	Hi-Def	高畫質
javbus	高清	高清
javbus	高解像度	高清
javbus	High Definition	高清
javbus	高手	高手
javbus	タレント	高手
javbus	高中女生	高中女生
javbus	女子校生	高中女生
javbus	Schoolgirl	高中女生
javbus	哥德蘿莉	哥特萝莉
javbus	ゴシックロリータ	哥特萝莉
javbus	GothLoli	哥特萝莉
javbus	格鬥家	格斗家
javbus	格闘家	格斗家
javbus	Martial Arts	格斗家
javbus	アクション・格闘	格斗家
javbus	Action & Fighting	格斗家
javbus	各種職業	各种职业
javbus	職業色々	各种职业
javbus	Various Worker	各种职业
javbus	給女性觀眾	女性向
javbus	女性向け	女性向
javbus	Boys Love	女性向
javbus	更衣室	更衣室
javbus	脱衣所	更衣室
javbus	工作人員	工作人員
javbus	スタッフ	工作人員
javbus	公共廁所	公共廁所
javbus	公衆便所	公共廁所
javbus	公交車	公交車
javbus	バス	公交車
javbus	公司	公司
javbus	会社	公司
javbus	公寓	公寓
javbus	アパート	公寓
javbus	公園	公園
javbus	公主	公主
javbus	お姫様	公主
javbus	Princess	公主
javbus	勾引	勾引
javbus	購物	購物
javbus	買い物	購物
javbus	故事集	故事集
javbus	複数話	故事集
javbus	Series	故事集
javbus	寡婦	寡妇
javbus	未亡人	寡妇
javbus	Widow	寡妇
javbus	灌腸	灌肠
javbus	浣腸	灌肠
javbus	Enema	灌肠
javbus	灌入精液	灌入精液
javbus	精液流し込み・押込み	灌入精液
javbus	Semen poured	灌入精液
javbus	鬼混	鬼混
javbus	ピチピチ	鬼混
javbus	跪求	跪求
javbus	土下座	跪求
javbus	國外進口	国外进口
javbus	洋ピン・海外輸入	国外进口
javbus	Foreign Imports	国外进口
javbus	汗だく	流汗
javbus	Sweating	流汗
javbus	喝酒	喝酒
javbus	酒	喝酒
javbus	喝口水	喝口水
javbus	唾液を飲む	喝口水
javbus	saliva	喝口水
javbus	喝尿	喝尿
javbus	飲尿	喝尿
javbus	drinking piss	喝尿
javbus	合集	合集
javbus	ベスト・総集編	合集
javbus	Compilation	合集
javbus	合作作品	合作作品
javbus	コラボ作品	合作作品
javbus	Collaboration work	合作作品
javbus	和服	和服
javbus	着物	和服
javbus	和服・喪服	和服・丧服
javbus	和服・浴衣	和服・丧服
javbus	KIMONO	和服・丧服
javbus	和室	和室
javbus	黑暗系統	黑暗系统
javbus	ダーク系	黑暗系统
javbus	Dark system	黑暗系统
javbus	黑幫成員	黑帮成员
javbus	極道・任侠	黑帮成员
javbus	YAKUZA	黑帮成员
javbus	黑髮	黑髮
javbus	黒髪	黑髮
javbus	黑人	黑人
javbus	黒人とSEX	黑人
javbus	with a black man	黑人
javbus	黑人演員	黑人演员
javbus	黒人男優	黑人演员
javbus	Black Man	黑人演员
javbus	後入	後入
javbus	後入內射	後入內射
javbus	バック中出し	後入內射
javbus	Creampie-doggy	後入內射
javbus	虎牙	虎牙
javbus	八重歯	虎牙
javbus	护士	护士
javbus	看護婦・ナース	护士
javbus	Nurse	护士
javbus	護士	護士
javbus	看護婦	護士
javbus	花癡	花痴
javbus	淫乱・ハード系	花痴
javbus	Nymphomaniac	花痴
javbus	花嫁	新娘
javbus	幻想	幻想
javbus	ファンタジー	幻想
javbus	Fantasy	幻想
javbus	妄想	幻想
javbus	婚禮	婚禮
javbus	ウェディング	婚禮
javbus	混血	混血
javbus	ハーフ美女	混血
javbus	Mixed Race	混血
javbus	肌肉	肌肉
javbus	筋肉	肌肉
javbus	Muscular	肌肉
javbus	及膝襪	及膝袜
javbus	ニーソックス	及膝袜
javbus	Knee-High Socks	及膝袜
javbus	極小比基尼	極小比基尼
javbus	マイクロビキニ	極小比基尼
javbus	纪录片	纪录片
javbus	ドキュメンタリー	纪录片
javbus	Documentary	纪录片
javbus	妓女	妓女
javbus	キャバ嬢・風俗嬢	妓女
javbus	Club Hostess & Sex Worker	妓女
javbus	家教	家教
javbus	家庭教師	家教
javbus	Private Tutor	家教
javbus	家中	家中
javbus	自宅	家中
javbus	假陽具	假阳具
javbus	Dildo	假阳具
javbus	尖叫	尖叫
javbus	絶叫	尖叫
javbus	監禁	监禁
javbus	Confinement	监禁
javbus	檢查	檢查
javbus	診察	檢查
javbus	講師	讲师
javbus	インストラクター	讲师
javbus	Instructor	讲师
javbus	嬌小	嬌小
javbus	小柄	嬌小
javbus	嬌小的	娇小的
javbus	ミニ系・小柄	娇小的
javbus	Short & Petite	娇小的
javbus	角色扮演	Cosplay
javbus	コスプレ	Cosplay
javbus	Cosplay	Cosplay
javbus	教師	教師
javbus	教室	教室
javbus	教學	教学
javbus	How To	教学
javbus	姐姐	姐姐
javbus	お姉さん	姐姐
javbus	Older Sister	姐姐
javbus	姐妹	姐妹
javbus	姉・妹	姐妹
javbus	Older & Younger Sister	姐妹
javbus	介紹影片	介绍影片
javbus	イメージビデオ	介绍影片
javbus	Idol Video	介绍影片
javbus	借款	借款
javbus	借金	借款
javbus	紧缚	紧缚
javbus	縛り・緊縛	紧缚
javbus	Bondage	紧缚
javbus	緊縛	紧缚
javbus	ボンテージ	紧缚
javbus	緊身衣	紧身衣
javbus	レオタード	紧身衣
javbus	Leotards	紧身衣
javbus	Leotard	緊身衣
javbus	經典	经典
javbus	クラシック	经典
javbus	Classics	经典
javbus	經期	經期
javbus	生理中	經期
javbus	Menstruate	經期
javbus	精液流出	精液流出
javbus	中出し精液抱上げ垂流し	精液流出
javbus	air sperm discharge	精液流出
javbus	精液塗抹	精液塗抹
javbus	精液塗り込み	精液塗抹
javbus	semen body painting	精液塗抹
javbus	頸鏈	頸鏈
javbus	首かせ	頸鏈
javbus	choker	頸鏈
javbus	警察	警察
javbus	ミニスカポリス	警察
javbus	Police	警察
javbus	痙攣	痙攣
javbus	全身痙攣	痙攣
javbus	酒店	酒店
javbus	拘束	拘束
javbus	Tied Up	拘束
javbus	局部特寫	局部特写
javbus	局部アップ	局部特写
javbus	Genital Close-Up	局部特写
javbus	巨大陽具	巨大陽具
javbus	デカマラ	巨大陽具
javbus	巨尻	巨尻
javbus	Big Asses	巨尻
javbus	巨乳	巨乳
javbus	Big Tits	巨乳
javbus	巨臀	巨臀
javbus	劇情	劇情
javbus	ドラマ・ストーリー	劇情
javbus	Drama	劇情
javbus	捲髮	捲髮
javbus	クルクル巻髪	捲髮
javbus	Curly Hair	捲髮
javbus	開口器	開口器
javbus	開口具（ボールギャグ含）	開口器
javbus	Tool for opening mouse	開口器
javbus	看護	看護
javbus	介護士	看護
javbus	科幻	科幻
javbus	SF	科幻
javbus	Sci-Fi	科幻
javbus	客人	客人
javbus	お客	客人
javbus	空中小姐	空姐
javbus	スチュワーデス	空姐
javbus	Stewardess	空姐
javbus	CA	空中小姐
javbus	恐怖	恐怖
javbus	ホラー	恐怖
javbus	Horror	恐怖
javbus	口交	口交
javbus	フェラ	口交
javbus	Blowjob	口交
javbus	口內射精	口內射精
javbus	口内発射	口內射精
javbus	口射	口射
javbus	蝋燭	滴蜡
javbus	辣妹	辣妹
javbus	ギャル	辣妹
javbus	蠟燭	蠟燭
javbus	啦啦隊	啦啦隊
javbus	チアリーダー	啦啦隊
javbus	Chearleaders	啦啦隊
javbus	濫交	滥交
javbus	乱交	滥交
javbus	Orgy	滥交
javbus	爛醉如泥的	烂醉如泥的
javbus	泥酔	烂醉如泥的
javbus	Drunk Girl	烂醉如泥的
javbus	牢籠	牢籠
javbus	鉄格子	牢籠
javbus	bars/lock	牢籠
javbus	老師	老師
javbus	先生	老師
javbus	立即口交	立即口交
javbus	即ハメ	立即口交
javbus	Quickie	立即口交
javbus	Immediate Fcuk	立即口交
javbus	連褲襪	连裤袜
javbus	パンスト	连裤袜
javbus	Pantyhose	连裤袜
javbus	ストッキング	連褲襪
javbus	連續內射	連續內射
javbus	連続中出し	連續內射
javbus	連衣裙	連衣裙
javbus	ワンピース	連衣裙
javbus	戀愛	恋爱
javbus	恋愛	恋爱
javbus	Love	恋爱
javbus	戀乳癖	恋乳癖
javbus	巨乳フェチ	恋乳癖
javbus	Big Tits Lover	恋乳癖
javbus	戀腿癖	恋腿癖
javbus	脚フェチ	恋腿癖
javbus	Foot Fetish	恋腿癖
javbus	戀物癖	戀物癖
javbus	フェチ	戀物癖
javbus	獵豔	猎艳
javbus	Picking Up Girls	猎艳
javbus	淋浴	淋浴
javbus	シャワー	淋浴
javbus	鄰居	鄰居
javbus	ご近所	鄰居
javbus	凌辱	凌辱
javbus	辱め	凌辱
javbus	Torture & Rape	凌辱
javbus	イラマチオ	凌辱
javbus	Iramatio	凌辱
javbus	樓梯	樓梯
javbus	階段	樓梯
javbus	露出	露出
javbus	野外露出	露出
javbus	Outdoor	露出
javbus	亂搞	亂搞
javbus	複数プレイ	亂搞
javbus	亂交	亂交
javbus	亂倫	乱伦
javbus	近親相姦	乱伦
javbus	Incest	乱伦
javbus	輪姦	轮奸
javbus	Gang Bang	轮奸
javbus	輪姦中出し	輪姦
javbus	Gangbang	輪姦
javbus	蘿莉	蘿莉
javbus	ロリ	蘿莉
javbus	蘿莉塔	萝莉
javbus	ロリ系	萝莉
javbus	Lolicon	萝莉
javbus	裸體襪子	裸體襪子
javbus	裸ソックス	裸體襪子
javbus	Socks on Naked Body	裸體襪子
javbus	裸體圍裙	裸体围裙
javbus	裸エプロン	裸体围裙
javbus	Naked Apron	裸体围裙
javbus	旅館	旅館
javbus	旅行	旅行
javbus	媽媽	媽媽
javbus	ママ	媽媽
javbus	罵倒	骂倒
javbus	蠻橫嬌羞	蛮横娇羞
javbus	ツンデレ	蛮横娇羞
javbus	TSUNDERE	蛮横娇羞
javbus	貓耳女	猫耳女
javbus	ネコミミ・獣系	猫耳女
javbus	Animal Ears	猫耳女
javbus	貓眼	貓眼
javbus	ネコ目美人	貓眼
javbus	Cat's Eyes	貓眼
javbus	毛衣	毛衣
javbus	セーター	毛衣
javbus	美白	美白
javbus	美肌	美肌
javbus	美肌・美白	美肌
javbus	Beautiful Skin	美肌
javbus	美人	美人
javbus	美女	美人
javbus	美容師	美容師
javbus	エステティシャン	美容師
javbus	美容院	美容院
javbus	エステ	美容院
javbus	Massage Parlor	美容院
javbus	美乳	美乳
javbus	美少女	美少女
javbus	Beautiful Girl	美少女
javbus	美腿	美腿
javbus	美脚	美腿
javbus	美臀	美臀
javbus	美尻	美臀
javbus	美穴	美穴
javbus	美マン	美穴
javbus	Beautiful Pussy	美穴
javbus	門口	門口
javbus	玄関	門口
javbus	猛烈	猛烈
javbus	激しい	猛烈
javbus	迷你裙	迷你裙
javbus	ミニスカ	迷你裙
javbus	Miniskirt	迷你裙
javbus	ミニスカート	迷你裙
javbus	迷你裙警察	迷你裙警察
javbus	Miniskirt Police	迷你裙警察
javbus	迷你係列	迷你系列
javbus	ミニ系	迷你系列
javbus	Mini series	迷你系列
javbus	秘密	秘密
javbus	秘書	秘书
javbus	Secretary	秘书
javbus	密會	密會
javbus	密会	密會
javbus	密室	密室
javbus	面接	面试
javbus	面具	面具
javbus	仮面	面具
javbus	面具男	面具男
javbus	覆面男（マスク含）	面具男
javbus	Mask man	面具男
javbus	面試	面試
javbus	苗條	苗条
javbus	スレンダー	苗条
javbus	Slender	苗条
javbus	敏感	敏感
javbus	明星	明星
javbus	明星臉	明星脸
javbus	そっくりさん	明星脸
javbus	Lookalike	明星脸
javbus	模特	模特
javbus	モデル系	模特
javbus	模特兒	模特
javbus	モデル	模特
javbus	Model	模特
javbus	摩擦	摩擦
javbus	素股	摩擦
javbus	魔法少女	魔法少女
javbus	Magical Girl	魔法少女
javbus	魔女	魔女
javbus	母親	母亲
javbus	お母さん	母亲
javbus	MILF	母亲
javbus	母乳	母乳
javbus	Breast Milk	母乳
javbus	Mother's milk	母乳
javbus	奶奶	奶奶
javbus	男の潮吹き	男性高潮
javbus	男同性恋	男同性恋
javbus	ゲイ・ホモ	男同性恋
javbus	Gay	男同性恋
javbus	男友	男友
javbus	元カレ	男友
javbus	男装	男装
javbus	men's clothes	男装
javbus	內射	內射
javbus	中出し	內射
javbus	Creampie	內射
javbus	內射潮吹	內射潮吹
javbus	中出し精液潮混合噴射	內射潮吹
javbus	Mixed juice jet	內射潮吹
javbus	內射觀察	內射觀察
javbus	中出しクスコ覗き	內射觀察
javbus	Peeping Pussy	內射觀察
javbus	內衣	内衣
javbus	パンチラ	内衣
javbus	Panty Shot	内衣
javbus	下着	內衣
javbus	ランジェリー	内衣
javbus	Lingerie	内衣
javbus	逆レイプ	逆强奸
javbus	逆強姦	逆强奸
javbus	Reverse Rape	逆强奸
javbus	年輕人妻	年輕人妻
javbus	幼妻	年輕人妻
javbus	娘・養女	养女
javbus	牛仔褲	牛仔褲
javbus	ジーンズ	牛仔褲
javbus	農村	農村
javbus	田舎	農村
javbus	奴役	奴役
javbus	女大學生	女大学生
javbus	女子大生	女大学生
javbus	College Girl	女大学生
javbus	女祭司	女祭司
javbus	巫女	女祭司
javbus	Priestess	女祭司
javbus	女檢察官	女检察官
javbus	女捜査官	女检察官
javbus	Female Detective	女检察官
javbus	女教師	女教师
javbus	Female Teacher	女教师
javbus	女僕	女僕
javbus	メイド	女僕
javbus	Maid	女僕
javbus	女忍者	女忍者
javbus	くノ一	女忍者
javbus	Female Ninja	女忍者
javbus	女上司	女上司
javbus	女上位	女上位
javbus	騎乗位	女上位
javbus	Cowgirl	女上位
javbus	女生	女生
javbus	Gal	女生
javbus	女體盛	女體盛
javbus	女体盛り	女體盛
javbus	Foods on Body	女體盛
javbus	女同接吻	女同接吻
javbus	レズキス	女同接吻
javbus	Lesbian Kissing	女同接吻
javbus	女同性戀	女同性恋
javbus	レズ	女同性恋
javbus	Lesbian	女同性恋
javbus	女王	女王
javbus	Queen	女王
javbus	女王様	女王
javbus	女醫生	女医生
javbus	女医	女医生
javbus	Female Doctor	女医生
javbus	女傭	女佣
javbus	女優ベスト・総集編	女优精选合集
javbus	Actress Best Compilation	女优精选合集
javbus	女優按摩棒	女优按摩棒
javbus	Big Vibrator	女优按摩棒
javbus	女戰士	女战士
javbus	女戦士	女战士
javbus	Female Soldier	女战士
javbus	女主播	女主播
javbus	女子アナ	女主播
javbus	Female Anchor	女主播
javbus	女主人、女老板	女主人、女老板
javbus	女将・女主人	女主人、女老板
javbus	Housewife	女主人、女老板
javbus	女裝人妖	女装人妖
javbus	女装・男の娘	女装人妖
javbus	Cross Dresser	女装人妖
javbus	偶像	偶像
javbus	アイドル	偶像
javbus	偶像藝人	偶像艺人
javbus	アイドル・芸能人	偶像艺人
javbus	Idol & Celebrity	偶像艺人
javbus	嘔吐	呕吐
javbus	ゲロ	呕吐
javbus	Vomit	呕吐
javbus	拍攝現場	拍攝現場
javbus	撮影現場	拍攝現場
javbus	排便	排便
javbus	脱糞	排便
javbus	Pooping	排便
javbus	胖女人	胖女人
javbus	Chubby	胖女人
javbus	泡泡襪	泡泡袜
javbus	ルーズソックス	泡泡袜
javbus	Loose Socks	泡泡袜
javbus	朋友	朋友
javbus	友達	朋友
javbus	屁股	屁股
javbus	尻フェチ	屁股
javbus	Ass Lover	屁股
javbus	お尻	屁股
javbus	騙奸	騙奸
javbus	騙姦	騙奸
javbus	貧乳・微乳	贫乳・微乳
javbus	Small Tits	贫乳・微乳
javbus	婆婆	婆婆
javbus	義母	婆婆
javbus	Stepmom	婆婆
javbus	其他	其他
javbus	その他	其他
javbus	Others	其他
javbus	其他戀物癖	其他恋物癖
javbus	その他フェチ	其他恋物癖
javbus	Other Fetishes	其他恋物癖
javbus	旗袍	旗袍
javbus	チャイナドレス	旗袍
javbus	Chinese Dress	旗袍
javbus	China Doll	旗袍
javbus	騎乘內射	騎乘內射
javbus	騎乗位中出し	騎乘內射
javbus	Creampie-riding	騎乘內射
javbus	騎乘位	騎乘位
javbus	騎在臉上	騎在臉上
javbus	顔面騎乗	騎在臉上
javbus	Sitting on face	騎在臉上
javbus	企畫	企画
javbus	企画	企画
javbus	Variety	企画
javbus	企劃物	企劃物
javbus	企画物	企劃物
javbus	汽車性愛	车震
javbus	Car Sex	车震
javbus	千金小姐	大小姐
javbus	お嬢様・令嬢	大小姐
javbus	Princess & Mademoiselle	大小姐
javbus	強姦	强奸
javbus	Rape	强奸
javbus	情侶	情侣
javbus	カップル	情侣
javbus	Couple	情侣
javbus	情趣內衣	情趣內衣
javbus	セクシーランジェリー	情趣內衣
javbus	情人	情人
javbus	彼女	情人
javbus	親人	親人
javbus	近親○姦	親人
javbus	Kinshin-Soukan	親人
javbus	求職	求職
javbus	就職活動	求職
javbus	全裸	全裸
javbus	拳交	拳交
javbus	フィスト	拳交
javbus	Fisting	拳交
javbus	裙子	裙子
javbus	人妻	人妻
javbus	人氣系列	人氣系列
javbus	人気シリーズ	人氣系列
javbus	人妖	人妖
javbus	日焼け	晒黑
javbus	Suntan	晒黑
javbus	乳房	乳房
javbus	Beautiful Tits	乳房
javbus	乳交	乳交
javbus	パイズリ	乳交
javbus	Titty Fuck	乳交
javbus	Tits Job	乳交
javbus	乳液	乳汁
javbus	ローション	乳汁
javbus	Lotion	乳汁
javbus	軟体	软体
javbus	軟體	軟體
javbus	潤滑劑	潤滑劑
javbus	潤滑油	潤滑油
javbus	全身ローション	潤滑油
javbus	賽車女郎	赛车女郎
javbus	レースクィーン	赛车女郎
javbus	Race Queen	赛车女郎
javbus	散步	散步
javbus	散歩	散步
javbus	喪服	喪服
javbus	瘙癢	瘙痒
javbus	くすぐり	瘙痒
javbus	Tickling	瘙痒
javbus	色狼	色狼
javbus	痴漢	色狼
javbus	Pervert on Train	色狼
javbus	沙發	沙發
javbus	ソファ	沙發
javbus	曬痕	曬痕
javbus	日焼け跡	曬痕
javbus	上司	上司
javbus	少女	少女
javbus	舌頭	舌頭
javbus	舌	舌頭
javbus	射在大腿	射在大腿
javbus	太腿に精液	射在大腿
javbus	cum on Thigh	射在大腿
javbus	射在腹部	射在腹部
javbus	腹に精液	射在腹部
javbus	Cum on belly	射在腹部
javbus	射在屁股	射在屁股
javbus	尻に精液	射在屁股
javbus	cum on hip	射在屁股
javbus	射在頭髮	射在頭髮
javbus	髪に精液	射在頭髮
javbus	cum on hair	射在頭髮
javbus	射在外陰	射在外陰
javbus	マンコぶっかけ	射在外陰
javbus	Pussy Bukkake	射在外陰
javbus	射在胸部	射在胸部
javbus	胸に精液	射在胸部
javbus	Cum On tits	射在胸部
javbus	射在衣服上	射在衣服上
javbus	着衣に精液	射在衣服上
javbus	Cum on Clothes	射在衣服上
javbus	設置項目	设置项目
javbus	セット商品	设置项目
javbus	Set items	设置项目
javbus	攝影	攝影
javbus	撮影	攝影
javbus	身體意識	身体意识
javbus	ボディコン	身体意识
javbus	Tight Dress	身体意识
javbus	深膚色	深膚色
javbus	ギャル系	深膚色
javbus	深喉	深喉
javbus	Deep Throat	深喉
javbus	繩子	繩子
javbus	ロープ	繩子
javbus	失禁	失禁
javbus	食糞	食粪
javbus	時間停止	时间停止
javbus	Time Freezing	时间停止
javbus	實拍	實拍
javbus	ドキュメント/実録	實拍
javbus	視訊小姐	視訊小姐
javbus	デリヘル嬢	視訊小姐
javbus	手銬	手銬
javbus	手錠	手銬
javbus	Handcuffs	手銬
javbus	手淫	手淫
javbus	手指插入	指交
javbus	指マン	指交
javbus	Fingering	指交
javbus	首次	首次
javbus	初裏	首次
javbus	首次肛交	首次肛交
javbus	アナル処女強奪	首次肛交
javbus	Anal virgin	首次肛交
javbus	首次亮相	首次亮相
javbus	デビュー作品	首次亮相
javbus	Debut	首次亮相
javbus	首次內射	首次內射
javbus	人生初中出し	首次內射
javbus	first creampie	首次內射
javbus	首次作品	首次作品
javbus	初裏作品	首次作品
javbus	受付嬢	接待小姐
javbus	受虐	受虐
javbus	ドM	受虐
javbus	叔母さん	叔母阿姨
javbus	熟女/人妻	熟女
javbus	束縛	束縛
javbus	縛り	束縛
javbus	數位馬賽克	數位馬賽克
javbus	デジモ	數位馬賽克
javbus	Digital Mosaic	數位馬賽克
javbus	雙性人	双性人
javbus	ふたなり	双性人
javbus	Hermaphrodite	双性人
javbus	水手服	水手服
javbus	セーラー服	水手服
javbus	Sailor Uniform	水手服
javbus	Student Uniform	水手服
javbus	睡眠系	睡眠系
javbus	睡衣	睡衣
javbus	パジャマ	睡衣
javbus	順從	順從
javbus	おしとやか・何でもイイナリ	順從
javbus	Quiet / Obedient	順從
javbus	絲帶	絲帶
javbus	リボン	絲帶
javbus	送貨上門	送貨上門
javbus	宅配	送貨上門
javbus	素人	素人
javbus	素顏	素顏
javbus	素顔	素顏
javbus	榻榻米	榻榻米
javbus	畳	榻榻米
javbus	套裝	套裝
javbus	スーツ	套裝
javbus	特典あり（AVベースボール）	特典
javbus	特效	特效
javbus	特撮	特效
javbus	Special Effects	特效
javbus	體驗懺悔	体验忏悔
javbus	体験告白	体验忏悔
javbus	Experience confession	体验忏悔
javbus	體育服	体育服
javbus	体操着・ブルマ	体育服
javbus	Gym Clothes	体育服
javbus	剃毛	剃毛
javbus	Shave	剃毛
javbus	天堂TV	天堂TV
javbus	パラダイスTV	天堂TV
javbus	Paradise TV	天堂TV
javbus	舔蛋蛋	舔蛋蛋
javbus	タマ舐め	舔蛋蛋
javbus	舔耳朵	舔耳朵
javbus	男が女の耳を舐める	舔耳朵
javbus	licking the ear of the woman	舔耳朵
javbus	舔肛	舔肛
javbus	アナルなめ	舔肛
javbus	舔腳	舔腳
javbus	男の足舐め	舔腳
javbus	licking foot of the man	舔腳
javbus	舔陰	舔阴
javbus	クンニ	舔阴
javbus	Cunnilingus	舔阴
javbus	跳蛋	跳蛋
javbus	Egg Vibrator	跳蛋
javbus	跳舞	跳舞
javbus	ダンス	跳舞
javbus	Dance	跳舞
javbus	通姦	通奸
javbus	不倫	通奸
javbus	Adultery	通奸
javbus	同事	同事
javbus	同僚	同事
javbus	同性戀	同性戀
javbus	童年朋友	童年朋友
javbus	幼なじみ	童年朋友
javbus	Childhood Friend	童年朋友
javbus	偷窥	偷窥
javbus	盗撮・のぞき	偷窥
javbus	Voyeur	偷窥
javbus	偷窺	偷窺
javbus	のぞき	偷窺
javbus	偷拍	偷拍
javbus	盗撮	偷拍
javbus	投稿	投稿
javbus	Homemade	投稿
javbus	兔女郎	兔女郎
javbus	バニーガール	兔女郎
javbus	Bunny Girl	兔女郎
javbus	推薦作品	推薦作品
javbus	店長推薦作品	推薦作品
javbus	Editor's Pick	推薦作品
javbus	推銷	推銷
javbus	訪問販売	推銷
javbus	吞精	吞精
javbus	ごっくん	吞精
javbus	Cum Swallowing	吞精
javbus	Gokkun	吞精
javbus	娃娃	娃娃
javbus	ドール	娃娃
javbus	Doll	娃娃
javbus	襪	襪
javbus	Stocking	襪
javbus	外觀相似	外觀相似
javbus	外遇	外遇
javbus	浮気	外遇
javbus	玩具	玩具
javbus	おもちゃ	玩具
javbus	Sex Toys	玩具
javbus	玩弄肛門	玩弄肛門
javbus	アナル玩弄	玩弄肛門
javbus	Anal toying	玩弄肛門
javbus	晚禮服	晚禮服
javbus	ドレス	晚禮服
javbus	網襪	網襪
javbus	網タイツ	網襪
javbus	Net tights	網襪
javbus	Daydream	妄想
javbus	妄想族	妄想族
javbus	微乳	微乳
javbus	為智能手機推薦垂直視頻	手机视频
javbus	スマホ推奨縦動画	手机视频
javbus	Recommended vertical video for smartphone	手机视频
javbus	圍裙	圍裙
javbus	エプロン	圍裙
javbus	猥褻穿著	猥亵穿着
javbus	着エロ	猥亵穿着
javbus	Non-nude Erotica	猥亵穿着
javbus	温泉	温泉
javbus	Hot Spring	温泉
javbus	溫泉	溫泉
javbus	問卷	問卷
javbus	アンケート	問卷
javbus	問題	問題
javbus	質問	問題
javbus	屋頂	屋頂
javbus	屋上	屋頂
javbus	無毛	无毛
javbus	パイパン	无毛
javbus	Shaved Pussy	无毛
javbus	shaved	無毛
javbus	無套	無套
javbus	生ハメ・生姦	無套
javbus	西裝	西裝
javbus	ブレザー	西裝
javbus	Blazer	西裝
javbus	吸精	吸精
javbus	掃除	吸精
javbus	洗澡	洗澡
javbus	風呂	洗澡
javbus	戲劇	戏剧
javbus	ドラマ	戏剧
javbus	下流	下流
javbus	卑猥	下流
javbus	下午	下午
javbus	昼下がり	下午
javbus	限時降價	限時降價
javbus	期間限定セール	限時降價
javbus	Sale (limited time)	限時降價
javbus	項圈	項圈
javbus	首輪	項圈
javbus	collar(BDSM)	項圈
javbus	小便	小便
javbus	小姐	小姐
javbus	キャバ嬢	小姐
javbus	小麥色	小麥色
javbus	小麦肌	小麥色
javbus	校服	校服
javbus	学生服	校服
javbus	School Uniform	校服
javbus	新婚	新婚
javbus	新婚夫婦	新婚
javbus	新年	新年
javbus	年間	新年
javbus	新娘、年輕妻子	新娘、年轻妻子
javbus	花嫁・若妻	新娘、年轻妻子
javbus	Young Wife	新娘、年轻妻子
javbus	新人	新人
javbus	新手	新手
javbus	初AV	新手
javbus	性愛	性爱
javbus	Eros	性爱
javbus	性伴侶	性伴侶
javbus	セフレ	性伴侶
javbus	性別轉型·女性化	性转·女性化
javbus	性転換・女体化	性转·女性化
javbus	Gender transformation·feminization	性转·女性化
javbus	性感	性感
javbus	性感的	性感的
javbus	Sexy	性感的
javbus	性奴	性奴
javbus	調教・奴隷	性奴
javbus	Sex Slave	性奴
javbus	性騷擾	性骚扰
javbus	Molester	性骚扰
javbus	胸チラ	露胸
javbus	休閒裝	休閒裝
javbus	普段着	休閒裝
javbus	羞恥	羞耻
javbus	Shame	羞耻
javbus	破廉恥	羞恥
javbus	懸掛	懸掛
javbus	吊り下げ・磔	懸掛
javbus	Hung ceiling	懸掛
javbus	學生	學生
javbus	學生（其他）	学生（其他）
javbus	学生（その他）	学生（其他）
javbus	Student (Other)	学生（其他）
javbus	學校	學校
javbus	学校	學校
javbus	學校泳裝	学校泳装
javbus	競泳・スクール水着	学校泳装
javbus	School Swimsuits	学校泳装
javbus	學校作品	学校作品
javbus	学園もの	学校作品
javbus	School	学校作品
javbus	鴨嘴	鸭嘴
javbus	クスコ	鸭嘴
javbus	Gyno Exam	鸭嘴
javbus	Cusco	鴨嘴
javbus	壓力	壓力
javbus	ストレス	壓力
javbus	亞洲女演員	亚洲女演员
javbus	アジア女優	亚洲女演员
javbus	Asian Actress	亚洲女演员
javbus	顏面騎乘	颜面骑乘
javbus	Face Sitting	颜面骑乘
javbus	顏射	颜射
javbus	顔射	颜射
javbus	Facial	颜射
javbus	ぶっかけ	颜射
javbus	BUKKAKE	颜射
javbus	Facial Cumshot	顏射
javbus	眼鏡	眼镜
javbus	めがね	眼镜
javbus	Glasses	眼镜
javbus	眼淚	眼淚
javbus	本気泣き	眼淚
javbus	tears	眼淚
javbus	眼罩	眼罩
javbus	目隠し	眼罩
javbus	Eye Bandage	眼罩
javbus	陽具腰帶	陽具腰帶
javbus	ペニパン	陽具腰帶
javbus	陽台	陽台
javbus	ベランダ	陽台
javbus	Porch	陽台
javbus	藥物	药物
javbus	ドラッグ	药物
javbus	Drugs	药物
javbus	野外	野外
javbus	Outdoors	野外
javbus	野外・露出	野外・露出
javbus	業餘	业余
javbus	Amateur	业余
javbus	醫生	醫生
javbus	醫院	醫院
javbus	病院	醫院
javbus	已婚婦女	已婚妇女
javbus	Married Woman	已婚妇女
javbus	椅子	椅子
javbus	異物插入	異物插入
javbus	Foreign	異物插入
javbus	陰道放入食物	陰道放入食物
javbus	マンコに食物入れ	陰道放入食物
javbus	food in pussy	陰道放入食物
javbus	陰道觀察	陰道觀察
javbus	クスコ膣内見せ	陰道觀察
javbus	speculum	陰道觀察
javbus	陰道擴張	陰道擴張
javbus	クスコ開帳	陰道擴張
javbus	陰屁	陰屁
javbus	マン屁	陰屁
javbus	淫蕩	淫蕩
javbus	マンネリ	淫蕩
javbus	淫亂	淫亂
javbus	淫乱	淫亂
javbus	淫語	淫语
javbus	Dirty Talk	淫语
javbus	淫語責め	淫語
javbus	Verbal Seduction	淫語
javbus	speaking erotic word	淫語
javbus	飲み会・合コン	酒会・联谊会
javbus	Golden Shower	饮尿
javbus	泳衣	泳衣
javbus	水着	泳衣
javbus	泳裝	泳装
javbus	Swimsuits	泳装
javbus	遊戲的真人版	游戏真人版
javbus	ゲーム実写版	游戏真人版
javbus	Live Game Filming Edition	游戏真人版
javbus	游泳池	游泳池
javbus	プール	游泳池
javbus	誘惑	誘惑
javbus	浴室	浴室
javbus	ソープ	浴室
javbus	浴衣和服	浴衣和服
javbus	浴衣・着物	浴衣和服
javbus	慾求不滿	慾求不滿
javbus	欲求不満	慾求不滿
javbus	原作コラボ	原作真人版
javbus	Original Collaboration	原作真人版
javbus	遠程操作	遠程操作
javbus	遠隔操作	遠程操作
javbus	願望	願望
javbus	願い	願望
javbus	約會	約會
javbus	岳母	岳母
javbus	孕ませ	孕育
javbus	孕婦	孕妇
javbus	妊婦	孕妇
javbus	Pregnant	孕妇
javbus	妊娠	孕婦
javbus	運動	运动
javbus	スポーツ	运动
javbus	Sports	运动
javbus	運動系	運動系
javbus	アスリート系	運動系
javbus	Athlete	運動系
javbus	再會	再會
javbus	再会	再會
javbus	早漏	早漏
javbus	Premature Ejaculation	早漏
javbus	早洩	早洩
javbus	早抜き	早洩
javbus	展場女孩	展场女孩
javbus	キャンギャル	展场女孩
javbus	Campaign Girl	展场女孩
javbus	站立位	站立位
javbus	駅弁	站立位
javbus	站立姿勢	站立姿勢
javbus	立位	站立姿勢
javbus	丈夫	丈夫
javbus	夫	丈夫
javbus	折磨	折磨
javbus	拷問	折磨
javbus	Torture	折磨
javbus	振動	振動
javbus	正太控	正太控
javbus	ショタ	正太控
javbus	Shotacon	正太控
javbus	職員	職員
javbus	キャリアウーマン	職員
javbus	指法	指法
javbus	制服	制服
javbus	Uniform	制服
javbus	治癒系	治癒系
javbus	癒し系	治癒系
javbus	Heal	治癒系
javbus	中出	中出
javbus	主動	主動
javbus	積極的	主動
javbus	主婦	主婦
javbus	主觀視角	主观视角
javbus	主観	主观视角
javbus	住一宿	住一宿
javbus	一泊	住一宿
javbus	住宅	住宅
javbus	注視	注視
javbus	目線	注視
javbus	桌子	桌子
javbus	テーブル	桌子
javbus	子宮頸	子宫颈
javbus	ポルチオ	子宫颈
javbus	G-Spot	子宫颈
javbus	自慰	自慰
javbus	オナニー	自慰
javbus	Masturbation	自慰
javbus	masterbation	自慰
javbus	字幕	字幕
javbus	Subtitle	字幕
javbus	Subtile	字幕
javbus	足交	足交
javbus	足コキ	足交
javbus	Footjob	足交
javbus	最佳合集	最佳合集
javbus	ベスト、総集編	最佳合集
javbus	做家務	做家務
javbus	家事	做家務
javdb	16小時以上作品	16小时以上作品
javdb	Over 16 hours	16小时以上作品
javdb	1v1性交	1v1性交
javdb	Hardcore Fuck	1v1性交
javdb	2018暢銷Top100	2018暢銷Top100
javdb	Fiscal 2018 selling top 100	2018暢銷Top100
javdb	3D	3D
javdb	3P	3P
javdb	Threesome	3P
javdb	4K	4K
javdb	4P	4P
javdb	Foursome	4P
javdb	4小時以上作品	4小时以上作品
javdb	4HR+	4小时以上作品
javdb	69	69
javdb	COSPLAY服飾	Cosplay
javdb	Cosplay Costumes	Cosplay
javdb	DVD已售罄	DVD已售罄
javdb	DVD is being sold out!	DVD已售罄
javdb	HDTV	HDTV
javdb	HD DVD	HDTV
javdb	M女	M女
javdb	M woman	M女
javdb	M字開腿	M字開腿
javdb	M-leg	M字開腿
javdb	M男	M男
javdb	Submissive Men	M男
javdb	Strap-M man Trombone	M男
javdb	OL	OL
javdb	R-15	R-15
javdb	SM	SM
javdb	VR	VR
javdb	不穿內褲	不穿内裤
javdb	No underwear	不穿内裤
javdb	不穿胸罩	不穿胸罩
javdb	No bra	不穿胸罩
javdb	中出	中出
javdb	Creampie	中出
javdb	主觀視角	主观视角
javdb	Subjectivity	主观视角
javdb	乳交	乳交
javdb	Titty Fuck	乳交
javdb	Boobsjob	乳交
javdb	乳液	乳汁
javdb	Lotion	乳汁
javdb	Complementary massage	乳汁
javdb	乳釘、穿孔、乳環	乳钉、乳环
javdb	Nipple, Piercing, Nipple Ring	乳钉、乳环
javdb	亂倫	乱伦
javdb	Insult	乱伦
javdb	Incest	乱伦
javdb	二穴同入	二穴同时插入
javdb	Fit two holes	二穴同时插入
javdb	二穴同插	二穴同插
javdb	Double Penetration	二穴同插
javdb	亞洲	亚洲
javdb	Asian	亚洲
javdb	亞洲人	亞洲人
javdb	亞洲女演員	亚洲女演员
javdb	Other Asian	亚洲女演员
javdb	人妻	人妻
javdb	Married woman	人妻
javdb	人氣標題	人氣標題
javdb	Popular title	人氣標題
javdb	人體彩繪	人體彩繪
javdb	Body Painting	人體彩繪
javdb	介紹影片	介绍影片
javdb	Image Video	介绍影片
javdb	企畫	企画
javdb	Planning	企画
javdb	伴侶	伴侣
javdb	Companion	伴侣
javdb	俄國人	俄國人
javdb	Russian	俄國人
javdb	保姆	保姆
javdb	Babysitter	保姆
javdb	修剪的陰毛	修剪的陰毛
javdb	Trimmed Pussy	修剪的陰毛
javdb	修女	修女
javdb	Nun	修女
javdb	俯臥後入式	俯臥後入式
javdb	Prone Bone	俯臥後入式
javdb	倒追	倒追
javdb	Reserved Role	倒追
javdb	假陽具	假陽具
javdb	Dildo	假陽具
javdb	停車場	停車場
javdb	Parking Lot	停車場
javdb	側躺後入	側躺後入
javdb	Spooning	側躺後入
javdb	偶像	偶像
javdb	Idol	偶像
javdb	偷窺	偷窥
javdb	Voyeur	偷窥
javdb	Peeping	偷窥
javdb	Voyeurism	偷窥
javdb	催眠	催眠
javdb	Hypnosis	催眠
javdb	傳教剪刀式	傳教剪刀式
javdb	Splitter	傳教剪刀式
javdb	傳教士	傳教士
javdb	Missionary	傳教士
javdb	兔女郎	兔女郎
javdb	Bunny Girl	兔女郎
javdb	內射	內射
javdb	內衣	内衣
javdb	Lingerie	内衣
javdb	內褲	內褲
javdb	Briefs	內褲
javdb	全裸	全裸
javdb	Nude	全裸
javdb	兩女一男	兩女一男
javdb	FFM	兩女一男
javdb	兩男一女	兩男一女
javdb	MMF	兩男一女
javdb	兩男兩女	兩男兩女
javdb	MMFF	兩男兩女
javdb	公主	公主
javdb	Princess	公主
javdb	公共場所	公共場所
javdb	In public places ...	公共場所
javdb	公園	公園
javdb	Park	公園
javdb	共演	共演
javdb	Co-act	共演
javdb	其他	其他
javdb	Otherwise	其他
javdb	Other	其他
javdb	其他學生	其他学生
javdb	Other Students	其他学生
javdb	其他戀物癖	其他恋物癖
javdb	Other Fetish	其他恋物癖
javdb	冒險	冒险
javdb	Adventure	冒险
javdb	凌辱	凌辱
javdb	Abuse	凌辱
javdb	出軌	出轨
javdb	Affair	出轨
javdb	Adultery	出轨
javdb	制服	制服
javdb	Uniform	制服
javdb	制服外套	制服外套
javdb	Blazer	制服外套
javdb	刺青紋身	刺青纹身
javdb	Tattoos	刺青纹身
javdb	剃毛	剃毛
javdb	Shave	剃毛
javdb	前吞後入	前吞後入
javdb	Spit Roast	前吞後入
javdb	劇院	劇院
javdb	Theater	劇院
javdb	動漫	動漫
javdb	Anime	動漫
javdb	動畫人物	动画人物
javdb	Anime Characters	动画人物
javdb	勻稱身材	勻稱身材
javdb	Average Body	勻稱身材
javdb	南國度假地	南國度假地
javdb	In tropical resort ...	南國度假地
javdb	原作改編	原作改編
javdb	Original Collaboration	原作改編
javdb	去背影片	绿幕片
javdb	Chroma Key	绿幕片
javdb	友誼	友谊
javdb	Friendship	友谊
javdb	口交	口交
javdb	Blow	口交
javdb	Blowjob	口交
javdb	口塞	口塞
javdb	Gag (gag)	口塞
javdb	口塞器	口塞器
javdb	Ball Gag	口塞器
javdb	口爆	口爆
javdb	Cum Eating	口爆
javdb	口爆/吞精	口爆/吞精
javdb	Cum Eating / Cum	口爆/吞精
javdb	口球	口球
javdb	Mouth Gag	口球
javdb	各種職業	各种职业
javdb	Various Professions	各种职业
javdb	吊帶	吊帶
javdb	Suspenders	吊帶
javdb	吊襪腰帶	吊襪腰帶
javdb	Garter Belt	吊襪腰帶
javdb	吞精	吞精
javdb	Cum	吞精
javdb	Swallow	吞精
javdb	和服	和服
javdb	Kimono	和服
javdb	和服，喪服	和服?丧服
javdb	Kimono, Mourning	和服?丧服
javdb	唾液敷面	唾液敷面
javdb	Saliva face licking	唾液敷面
javdb	單純	單純
javdb	Beginner (novice)	單純
javdb	單體作品	單體作品
javdb	Solowork	單體作品
javdb	囚犯	囚犯
javdb	Prisoner	囚犯
javdb	國外進口	国外进口
javdb	Oversea Import	国外进口
javdb	圖書館	圖書館
javdb	Library	圖書館
javdb	在他人面前	在他人面前
javdb	In front of the others	在他人面前
javdb	多P	多P
javdb	3p, 4p	多P
javdb	多毛	多毛
javdb	Hairy	多毛
javdb	多男對一女	多男對一女
javdb	Gangbang	多男對一女
javdb	大小姐	大小姐
javdb	Miss	大小姐
javdb	大屁股	巨尻
javdb	Huge Butt	巨尻
javdb	Big ass	大屁股
javdb	大號美女	大號美女
javdb	BBW	大號美女
javdb	大陰莖	大陰莖
javdb	Big Cock	大陰莖
javdb	天賦	天賦
javdb	Talent	天賦
javdb	太太	太太
javdb	Madame	太太
javdb	太陽鏡	太陽鏡
javdb	Sun Glasses	太陽鏡
javdb	夫妻交換	夫妻交換
javdb	Couple exchange	夫妻交換
javdb	奇異的	猎奇
javdb	Bizarre	猎奇
javdb	奇聞趣事	奇聞趣事
javdb	Gonzo	奇聞趣事
javdb	奧斯曼株式會社	奧斯曼株式會社
javdb	Pussy Development Co., Ltd.	奧斯曼株式會社
javdb	女上位	女上位
javdb	Cowgirl	女上位
javdb	女主播	女主播
javdb	Anchorwoman	女主播
javdb	女主角	女主角
javdb	Heroine	女主角
javdb	女傭	女佣
javdb	Maid	女佣
javdb	女優按摩棒	女优按摩棒
javdb	Electric Massager	女优按摩棒
javdb	女兒	女儿
javdb	Daughter	女儿
javdb	女友	女友
javdb	Girlfriend	女友
javdb	女同性戀	女同性恋
javdb	Lesbian	女同性恋
javdb	女同接吻	女同接吻
javdb	Lesbian Kiss	女同接吻
javdb	女商人	女商人
javdb	Business Woman	女商人
javdb	女大學生	女大学生
javdb	College Students	女大学生
javdb	College student girl	女大学生
javdb	女子高生製服	女子高生製服
javdb	Schoolgirl uniforms	女子高生製服
javdb	女學生	女學生
javdb	Schoolgirl	女學生
javdb	School Girl	女學生
javdb	女忍者	女忍者
javdb	Female Ninja	女忍者
javdb	女戰士	女战士
javdb	Female Warrior	女战士
javdb	Soldier Girl	女战士
javdb	女抖S	女抖S
javdb	Dominatrix	女抖S
javdb	女教師	女教师
javdb	Female Teacher	女教师
javdb	女服務員	女服務員
javdb	Waitress	女服務員
javdb	女檢察官	女检察官
javdb	Female Investigator	女检察官
javdb	女王	女王
javdb	Queen	女王
javdb	女神	女神
javdb	Goddess	女神
javdb	女祭司	女祭司
javdb	Priestess	女祭司
javdb	女童子軍	女童子軍
javdb	Girl Scout	女童子軍
javdb	女裝人妖	女装人妖
javdb	Cross Dressing	女装人妖
javdb	女醫生	女医生
javdb	Female Doctor	女医生
javdb	Woman doctor	女医生
javdb	女體料理	女體料理
javdb	Lady body cuisine	女體料理
javdb	奴隸	奴隶
javdb	Slave	奴隶
javdb	妄想	妄想
javdb	Delusion	妄想
javdb	妊娠	妊娠
javdb	Pregnancy	妊娠
javdb	妓女	妓女
javdb	Prostitutes	妓女
javdb	妹妹	妹妹
javdb	Sister	妹妹
javdb	妻子	妻子
javdb	Wife	妻子
javdb	姐姐	姐姐
javdb	Older Sister	姐姐
javdb	娃娃	娃娃
javdb	Doll	娃娃
javdb	婆婆	婆婆
javdb	Stepmother	婆婆
javdb	婚禮	婚禮
javdb	Wedding	婚禮
javdb	婚紗禮服	婚紗禮服
javdb	Wedding dress	婚紗禮服
javdb	媽媽	媽媽
javdb	Mom	媽媽
javdb	媽媽的朋友	媽媽的朋友
javdb	Moms friend	媽媽的朋友
javdb	子宮頸	子宫颈
javdb	Cervix	子宫颈
javdb	孕婦	孕妇
javdb	Pregnant Woman	孕妇
javdb	學校	學校
javdb	School	學校
javdb	學校作品	学校作品
javdb	School Stuff	学校作品
javdb	學校泳裝	学校泳装
javdb	School Swimsuit	学校泳装
javdb	客廳	客廳
javdb	Living Room	客廳
javdb	室內	室內
javdb	Indoors	室內
javdb	家庭教師	家庭教師
javdb	Governess	家庭教師
javdb	家教	家教
javdb	Tutor	家教
javdb	寡婦	寡妇
javdb	Widow	寡妇
javdb	寫真	寫真
javdb	Photo gallery	寫真
javdb	寫真偶像	写真偶像
javdb	Gravure	写真偶像
javdb	射精	射精
javdb	Cumshot	射精
javdb	尋歡洞	尋歡洞
javdb	Glory Hole	尋歡洞
javdb	導尿	导尿
javdb	Urethral Cathing	导尿
javdb	小便	小便
javdb	Piss	小便
javdb	小個子美女	小個子美女
javdb	Petite	小個子美女
javdb	小屁股	小屁股
javdb	Small Ass	小屁股
javdb	少女	少女
javdb	Teen	少女
javdb	尿失禁	尿失禁
javdb	Pissing incontinence	尿失禁
javdb	局部特寫	局部特写
javdb	Close Up	局部特写
javdb	展場女孩	展场女孩
javdb	Booth Girl	展场女孩
javdb	左右口交	左右口交
javdb	Double Blow	左右口交
javdb	巨乳	巨乳
javdb	Big Tits	巨乳
javdb	巨乳爆乳	巨乳爆乳
javdb	巨大陰莖	巨根
javdb	已婚婦女	已婚妇女
javdb	帽子	帽子
javdb	Cap	帽子
javdb	幕後花絮	幕後花絮
javdb	Behind The Scenes	幕後花絮
javdb	平胸	平胸
javdb	Tits	平胸
javdb	年輕女孩	年轻女孩
javdb	Young Gals	年轻女孩
javdb	幼妻	幼妻
javdb	Young wife	幼妻
javdb	店長推薦	店長推薦
javdb	Shop manager recommended	店長推薦
javdb	廚師	廚師
javdb	Chef	廚師
javdb	廚房	廚房
javdb	Kitchen	廚房
javdb	強姦	强奸
javdb	Rape	强奸
javdb	形象俱樂部	形象俱乐部
javdb	Image Club	形象俱乐部
javdb	律師	律師
javdb	Lawyer	律師
javdb	後入	后入
javdb	Doggy style	后入
javdb	御宅族	御宅族
javdb	Otaku	御宅族
javdb	復古	復古
javdb	Retro movies	復古
javdb	復活節	復活節
javdb	Easter	復活節
javdb	微變態	微變態
javdb	Kinky	微變態
javdb	心理驚悚	心理驚悚
javdb	Psychological thriller	心理驚悚
javdb	性奴	性奴
javdb	Sexual slavery	性奴
javdb	性愛	性爱
javdb	Sex	性爱
javdb	性愛專家	性愛專家
javdb	Sex Expert	性愛專家
javdb	性感的	性感的
javdb	Sexy	性感的
javdb	性轉換·女體化	性轉換·女體化
javdb	Sexual transformation	性轉換·女體化
javdb	性騷擾	性骚扰
javdb	Molester	性骚扰
javdb	恐怖	恐怖
javdb	Horror	恐怖
javdb	情侶	情侣
javdb	Couple	情侣
javdb	情侶幻想	情侶幻想
javdb	Couples Fantasies	情侶幻想
javdb	惡作劇	恶作剧
javdb	Prank	恶作剧
javdb	惡搞	惡搞
javdb	Parody	惡搞
javdb	愛好，文化	爱好?文化
javdb	Hobby, Culture	爱好?文化
javdb	感官作品	感官作品
javdb	Sensuality	感官作品
javdb	感恩節	感恩節
javdb	Thanksgiving	感恩節
javdb	感謝祭	感谢祭
javdb	Fan Appreciation	感谢祭
javdb	懷舊	懷舊
javdb	Nostalgic	懷舊
javdb	懸疑	悬疑
javdb	Suspense	悬疑
javdb	戀乳癖	恋乳癖
javdb	Busty Fetish	恋乳癖
javdb	戀愛	恋爱
javdb	Love	恋爱
javdb	戀物癖	恋物癖
javdb	Fetish	恋物癖
javdb	戀腿癖	恋腿癖
javdb	Leg Fetish	恋腿癖
javdb	成人電影	成人电影
javdb	Adult Movie	成人电影
javdb	成熟妈妈	成熟妈妈
javdb	MILF	成熟妈妈
javdb	戰鬥行動	战斗行动
javdb	Fighting Action	战斗行动
javdb	戲劇	戏剧
javdb	Drama	戏剧
javdb	戶外	户外
javdb	Outdoors	户外
javdb	Ourdoor	户外
javdb	手指插入	指交
javdb	Finger Fuck	指交
javdb	手淫	手淫
javdb	Handjob	手淫
javdb	Masturbation	手淫
javdb	打屁股	打屁股
javdb	Spanking	打屁股
javdb	打手槍	打手槍
javdb	打樁式	打樁式
javdb	Pile Driver	打樁式
javdb	打飛機	打飛機
javdb	投稿	投稿
javdb	User Submission	投稿
javdb	抖M	抖M
javdb	拉丁美女	拉丁美女
javdb	Latina	拉丁美女
javdb	拉拉隊	拉拉隊
javdb	Cheerleader	拉拉隊
javdb	拉拉隊長	拉拉隊長
javdb	拘束	拘束
javdb	Restraint	拘束
javdb	拳交	拳交
javdb	Fisting	拳交
javdb	按摩	按摩
javdb	Massage	按摩
javdb	按摩棒	按摩棒
javdb	Vibe	按摩棒
javdb	按摩油	按摩油
javdb	Oil	按摩油
javdb	捆綁	捆绑
javdb	Restraints	捆绑
javdb	Tied up	捆绑
javdb	捲髮	捲髮
javdb	Curls	捲髮
javdb	排便	排便
javdb	Defecation	排便
javdb	採訪	採訪
javdb	Interview	採訪
javdb	接吻	接吻
javdb	Kiss	接吻
javdb	Kissing	接吻
javdb	插入異物	插入异物
javdb	Foreign Objects	插入异物
javdb	換妻	換妻
javdb	Wife Swap	換妻
javdb	搔癢	搔癢
javdb	Itching	搔癢
javdb	搭訕	搭訕
javdb	Nampa	搭訕
javdb	播音員	播音員
javdb	Announcer	播音員
javdb	放尿	放尿
javdb	Urination	放尿
javdb	故事集	故事集
javdb	Multiple Story	故事集
javdb	救生員	救生員
javdb	Lifeguard	救生員
javdb	教學	教学
javdb	How To	教学
javdb	數位馬賽克	數位馬賽克
javdb	Digital Mosaic	數位馬賽克
javdb	新娘，年輕妻子	新娘?年轻妻子
javdb	Bride, Young Wife	新娘?年轻妻子
javdb	旁觀	旁觀
javdb	Watching	旁觀
javdb	旅行	旅行
javdb	Travel	旅行
javdb	旗袍	旗袍
javdb	Cheongsam	旗袍
javdb	明星臉	明星脸
javdb	Look-alike	明星脸
javdb	暗黑系	暗黑系
javdb	Dark System	暗黑系
javdb	曬痕	曬痕
javdb	Tan Lines	曬痕
javdb	曬黑	晒黑
javdb	Sun tan	晒黑
javdb	Suntan, dark complexion	晒黑
javdb	曬黑皮膚	曬黑皮膚
javdb	Tanned Skin	曬黑皮膚
javdb	曲線身材	曲線身材
javdb	Curvy Woman	曲線身材
javdb	更衣室	更衣室
javdb	Locker Room	更衣室
javdb	最新影片	最新影片
javdb	New Movies	最新影片
javdb	服務生	服务生
javdb	束縛	束縛
javdb	Bondage	束縛
javdb	校服	校服
javdb	School Uniform	校服
javdb	格鬥家	格斗家
javdb	Fighters	格斗家
javdb	桑拿	桑拿
javdb	Sauna	桑拿
javdb	業餘	业余
javdb	Amateur	业余
javdb	模擬	模拟
javdb	Simulation	模拟
javdb	模特兒	模特
javdb	Model	模特
javdb	歐洲人	歐洲人
javdb	European	歐洲人
javdb	正在上映	正在上映
javdb	Now showing	正在上映
javdb	正太控	正太控
javdb	Shotacon	正太控
javdb	正常	正常
javdb	Normal	正常
javdb	歷史劇	历史剧
javdb	Historical Play	历史剧
javdb	殘忍畫面	残忍画面
javdb	Cruel Expression	残忍画面
javdb	母乳	母乳
javdb	Breast Milk	母乳
javdb	母親	母亲
javdb	Mother	母亲
javdb	比基尼	比基尼
javdb	Bikini	比基尼
javdb	比基尼直線	比基尼直線
javdb	Landing strip	比基尼直線
javdb	水手	水手
javdb	Sailor	水手
javdb	水手服	水手服
javdb	Sailor Suit	水手服
javdb	水管工	水管工
javdb	Plumber	水管工
javdb	汽車	汽車
javdb	Car	汽車
javdb	汽車性愛	车震
javdb	Car Sex	车震
javdb	Car Play Car Sex	车震
javdb	法官	法官
javdb	Judge	法官
javdb	泡泡浴	泡泡浴
javdb	Turkish bath	泡泡浴
javdb	泡泡襪	泡泡袜
javdb	Loose Socks	泡泡袜
javdb	泳池	泳池
javdb	Pool	泳池
javdb	泳裝	泳装
javdb	Swimsuit	泳装
javdb	洗澡	洗澡
javdb	Bath	洗澡
javdb	派對	派對
javdb	Party	派對
javdb	流汗	流汗
javdb	Sweat	流汗
javdb	浪叫	浪叫
javdb	Large screaming	浪叫
javdb	浴室	浴室
javdb	Bathroom	浴室
javdb	浴缸	浴缸
javdb	Bathtub	浴缸
javdb	浴衣	浴衣
javdb	Yukata	浴衣
javdb	海灘	海灘
javdb	Beach	海灘
javdb	消防隊員	消防隊員
javdb	Firefighter	消防隊員
javdb	淋浴沐浴	淋浴/沐浴
javdb	Shower/bathing	淋浴/沐浴
javdb	淫亂S女	淫亂S女
javdb	Nasty S woman	淫亂S女
javdb	淫亂真實	淫乱?真实
javdb	Nasty, Hardcore	淫乱?真实
javdb	淫蕩手淫	淫蕩手淫
javdb	Soggy Masturbation	淫蕩手淫
javdb	淫語	淫语
javdb	Dirty Words	淫语
javdb	Dirty discourse	淫语
javdb	深喉	深喉
javdb	Deep Throating	深喉
javdb	Deep Throat	深喉
javdb	混血美女	混血美女
javdb	Beautiful mixed girl	混血美女
javdb	溫泉	温泉
javdb	Hot Spring	温泉
javdb	滑稽模仿	滑稽模仿
javdb	漁網褲襪	漁網褲襪
javdb	Fishnet tights	漁網褲襪
javdb	漂亮屁股	漂亮屁股
javdb	Nice Ass	漂亮屁股
javdb	潮吹	潮吹
javdb	Squirting	潮吹
javdb	濕身	濕身
javdb	Wet body	濕身
javdb	濕透	濕透
javdb	Transparent wet	濕透
javdb	濫交	滥交
javdb	Promiscuity	滥交
javdb	灌腸	灌肠
javdb	Enema	灌肠
javdb	無套內射	無套內射
javdb	Cum inside without condom	無套內射
javdb	無毛	无毛
javdb	Shaved	无毛
javdb	無碼流出	无码流出
javdb	Uncensored Leak	无码流出
javdb	無碼破解	無碼破解
javdb	Uncensored Crack	無碼破解
javdb	熟女	熟女
javdb	Mature Woman	熟女
javdb	Mature	熟女
javdb	爛醉如泥的	烂醉如泥的
javdb	Dead Drunk	烂醉如泥的
javdb	牛仔短褲	牛仔短褲
javdb	Jean Shorts	牛仔短褲
javdb	牛仔褲	牛仔褲
javdb	Jeans	牛仔褲
javdb	特務	特務
javdb	Special Agent	特務
javdb	特效	特效
javdb	Special Effects	特效
javdb	猥褻穿著	猥亵穿着
javdb	Erotic Wear	猥亵穿着
javdb	獨占	獨占
javdb	Exclusive	獨占
javdb	獨占影片	獨占影片
javdb	Exclusive movies	獨占影片
javdb	獨立製作	独立制作
javdb	Independents	独立制作
javdb	獵豔	猎艳
javdb	玩具	玩具
javdb	Toy	玩具
javdb	瑜伽	瑜伽
javdb	Yoga	瑜伽
javdb	瑜伽·健身	瑜伽·健身
javdb	Yoga·Fitness	瑜伽·健身
javdb	男同性戀	男同性恋
javdb	Gay	男同性恋
javdb	男性	男性
javdb	Male	男性
javdb	疊屁股	疊屁股
javdb	Ass Stacking	疊屁股
javdb	痴女	痴女
javdb	Female molester	痴女
javdb	痴女與M男	痴女與M男
javdb	Female molester and M guy	痴女與M男
javdb	痴漢	痴汉
javdb	瘦女孩	瘦女孩
javdb	Skinny	瘦女孩
javdb	瘦小身型	瘦小身型
javdb	Mini	瘦小身型
javdb	白人	白人
javdb	White Actress	白人
javdb	白天出軌	白天出轨
javdb	Cuckold	白天出轨
javdb	白眼失神	白眼失神
javdb	Roll your eyes	白眼失神
javdb	白虎	白虎
javdb	監獄	監獄
javdb	Prison	監獄
javdb	監禁	监禁
javdb	Confinement	监禁
javdb	眼罩	眼罩
javdb	Blind Fold	眼罩
javdb	眼鏡	眼镜
javdb	Glasses	眼镜
javdb	眼鏡娘	眼鏡娘
javdb	Glasses lady	眼鏡娘
javdb	睡衣	睡衣
javdb	Pyjamas	睡衣
javdb	知名女優	知名女優
javdb	Famous actress	知名女優
javdb	短裙	内衣
javdb	Skirt	内衣
javdb	短褲	短褲
javdb	shorts	短褲
javdb	短髮	短髮
javdb	Short hair	短髮
javdb	禮儀小姐	礼仪小姐
javdb	Hostesses	礼仪小姐
javdb	科幻	科幻
javdb	SF	科幻
javdb	秘書	秘书
javdb	Secretary	秘书
javdb	空中小姐	空姐
javdb	Stewardess	空姐
javdb	空姐	空姐
javdb	Flight Attendant	空姐
javdb	立即口交	立即口交
javdb	Impromptu Sex	立即口交
javdb	立即騎乘	立即騎乘
javdb	Immediate Saddle	立即騎乘
javdb	站立後入	站立後入
javdb	stand-back	站立後入
javdb	站立性交	站立性交
javdb	Standing style	站立性交
javdb	站立抽插	站立抽插
javdb	The Hanging Garden	站立抽插
javdb	站立背入式	站立背入式
javdb	Standing Doggystyle	站立背入式
javdb	童年朋友	童年朋友
javdb	Childhood Friend	童年朋友
javdb	第一人稱攝影	第一人称摄影
javdb	POV	第一人称摄影
javdb	第一人稱視角	第一人稱視角
javdb	第一人稱視角(POV)	第一人稱視角(POV)
javdb	粉紅	粉紅
javdb	Pink rotor	粉紅
javdb	粉絲作品	粉絲作品
javdb	Fan Submitted	粉絲作品
javdb	粗暴性愛	粗暴性愛
javdb	Rough Sex	粗暴性愛
javdb	精品收藏	精品收藏
javdb	Deals omnibus collection	精品收藏
javdb	精液交換	精液交換
javdb	Cum Swap	精液交換
javdb	精緻身材	精緻身材
javdb	Exquisite glamorous body	精緻身材
javdb	精選綜合	精选?综合
javdb	Best, Omnibus	精选?综合
javdb	糞便	粪便
javdb	Scatology	粪便
javdb	紀錄片	纪录片
javdb	Documentary	纪录片
javdb	約會	約會
javdb	dating	約會
javdb	紅頭髮	紅頭髮
javdb	Redhead	紅頭髮
javdb	紋身/穿孔	紋身/穿孔
javdb	Tattoo/Piercing	紋身/穿孔
javdb	純欲	純欲
javdb	Pure libido	純欲
javdb	素人	素人
javdb	素人作品	素人作品
javdb	絕頂高潮	絕頂高潮
javdb	Climax	絕頂高潮
javdb	給女性觀眾	女性向
javdb	For Women	女性向
javdb	絲襪	絲襪
javdb	Stockings	絲襪
javdb	Socks	絲襪
javdb	絲襪、過膝襪	过膝袜
javdb	Knee Socks	过膝袜
javdb	綁腿	綁腿
javdb	Leggings	綁腿
javdb	經典	经典
javdb	Classic	经典
javdb	經歷告白	經歷告白
javdb	Experience confession	經歷告白
javdb	綜合短篇	综合短篇
javdb	Omnibus	综合短篇
javdb	綜藝	綜藝
javdb	Variety Show	綜藝
javdb	綠帽男	綠帽男
javdb	維修工	維修工
javdb	Mechanic	維修工
javdb	緊縛	紧缚
javdb	緊身衣	紧身衣
javdb	Leotard	紧身衣
javdb	Corset	紧身衣
javdb	繼女	繼女
javdb	Stepdaughter	繼女
javdb	罪犯	罪犯
javdb	Criminal	罪犯
javdb	美乳	乳房
javdb	Breasts	乳房
javdb	美女	美女
javdb	Beauty	美女
javdb	美容院	美容院
javdb	Beauty Shop	美容院
javdb	美少女	美少女
javdb	Beautiful Girl	美少女
javdb	美少女電影	美少女电影
javdb	Beautiful Girl Movie	美少女电影
javdb	美穴	美穴
javdb	Beautiful Pussy	美穴
javdb	美腳	美脚
javdb	Beautiful foot	美脚
javdb	Beautiful legs	美脚
javdb	美臀	屁股
javdb	Butt	屁股
javdb	羞恥	羞耻
javdb	Humiliation	羞耻
javdb	群交	群交
javdb	Orgy	群交
javdb	翹臀	翹臀
javdb	Bubble Butt	翹臀
javdb	老太婆	老太婆
javdb	Old Women	老太婆
javdb	老師	老師
javdb	Teacher	老師
javdb	老年男性	老年男性
javdb	Old Men	老年男性
javdb	老闆	老闆
javdb	Boss	老闆
javdb	老闆娘，女主人	老板娘，女主人
javdb	Landlady, Hostess	老板娘，女主人
javdb	聖誕	聖誕
javdb	Christmas	聖誕
javdb	肉肉女	肉肉女
javdb	肌肉	肌肉
javdb	Muscle	肌肉
javdb	肌肉發達	肌肉發達
javdb	Muscular	肌肉發達
javdb	肛交	肛交
javdb	Anal Sex	肛交
javdb	Anal Play	肛交
javdb	Anal	肛交
javdb	肛交轉口交	肛交轉口交
javdb	Ass to Mouth	肛交轉口交
javdb	肛門?肛交	肛交
javdb	Anus	肛交
javdb	肛門射精	肛門射精
javdb	Anal Creampie	肛門射精
javdb	肛門擴張	肛門擴張
javdb	Gape	肛門擴張
javdb	背入式	背入式
javdb	Doggystyle	背入式
javdb	背後插入	背後插入
javdb	Intense back fuck	背後插入
javdb	背心	背心
javdb	Tank Top	背心
javdb	背部騎乘位	背部騎乘位
javdb	Back cowgirl	背部騎乘位
javdb	胖女人	胖女人
javdb	脫衣	脱衣
javdb	Undressing	脱衣
javdb	脫衣舞	脫衣舞
javdb	Stripper	脫衣舞
javdb	腔鏡	腔鏡
javdb	Endoscope	腔鏡
javdb	膠乳	膠乳
javdb	Latex	膠乳
javdb	臥室	臥室
javdb	Bedroom	臥室
javdb	自慰	自慰
javdb	自然乳房	自然乳房
javdb	Natural Tits	自然乳房
javdb	與外國人玩	與外國人玩
javdb	Play with the foreigners	與外國人玩
javdb	舔	舔
javdb	Licking	舔
javdb	舔肛	舔肛
javdb	Rimming	舔肛
javdb	舔陰	舔阴
javdb	Cunnilingus	舔阴
javdb	Pussy Licking	舔阴
javdb	船	船
javdb	Boat	船
javdb	芭蕾	芭蕾
javdb	Ballerina	芭蕾
javdb	苗條	苗条
javdb	Slender	苗条
javdb	萬聖節	萬聖節
javdb	Halloween	萬聖節
javdb	蒙面?面罩	蒙面?面罩
javdb	Masked	蒙面?面罩
javdb	蕩婦	荡妇
javdb	Slut	荡妇
javdb	蕾絲	蕾絲
javdb	蕾絲剪刀式	蕾絲剪刀式
javdb	Scissoring	蕾絲剪刀式
javdb	薄馬賽克	薄码
javdb	Risky Mosaic	薄码
javdb	藍色眼晴	藍色眼晴
javdb	Blue Eyes	藍色眼晴
javdb	藝人	艺人
javdb	Entertainer	艺人
javdb	藥物	药物
javdb	Drug	药物
javdb	蘿莉	蘿莉
javdb	Lolita	蘿莉
javdb	蘿莉塔	萝莉
javdb	蘿莉角色扮演	萝莉角色扮演
javdb	Lolita Gothic	萝莉角色扮演
javdb	處女	处女
javdb	Virgin	处女
javdb	處男	处男
javdb	Virgin Man	处男
javdb	蠟燭	蠟燭
javdb	Candle	蠟燭
javdb	蠻橫嬌羞	蛮横娇羞
javdb	Tsundere	蛮横娇羞
javdb	行動	行动
javdb	Action	行动
javdb	被外國人幹	被外国人干
javdb	Fucked by foreigners	被外国人干
javdb	裙子	裙子
javdb	Dress	裙子
javdb	裸體圍裙	裸体围裙
javdb	Naked Apron	裸体围裙
javdb	製服	製服
javdb	褐髮	褐髮
javdb	Brunette	褐髮
javdb	襯衫	襯衫
javdb	Blouse	襯衫
javdb	西方時	西方時
javdb	Western fashion	西方時
javdb	西洋片	西洋片
javdb	US/EU Porn	西洋片
javdb	角色扮演	Cosplay
javdb	Cosplay	Cosplay
javdb	角色扮演者	角色扮演者
javdb	Cosplayers	角色扮演者
javdb	觸手	触手
javdb	Tentacle	触手
javdb	觸摸打字	触摸打字
javdb	Touch Typing	触摸打字
javdb	訪問	访问
javdb	調教	调教
javdb	Training	调教
javdb	Femdom	调教
javdb	講師	讲师
javdb	Instructor	讲师
javdb	警察	警察
javdb	Police	警察
javdb	護士	护士
javdb	Nurse	护士
javdb	變性人	變性人
javdb	Transsexual	變性人
javdb	變性者	变性者
javdb	豐滿	豐滿
javdb	Voluptuous	豐滿
javdb	貓耳女	猫耳女
javdb	Catgirl	猫耳女
javdb	貧乳	貧乳
javdb	Tiny tits	貧乳
javdb	Small Tits	貧乳
javdb	賽車女郎	赛车女郎
javdb	Race Queen	赛车女郎
javdb	超乳	超乳
javdb	Ultra-Huge Tits	超乳
javdb	足交	足交
javdb	Footjob	足交
javdb	Feet	足交
javdb	足球	足球
javdb	Football	足球
javdb	跨種族	跨種族
javdb	Interracial	跨種族
javdb	跳	跳
javdb	vibrator	跳
javdb	跳舞	跳舞
javdb	Dance	跳舞
javdb	跳蛋	跳蛋
javdb	Egg Vibrator	跳蛋
javdb	身體意識	身体意识
javdb	Body Conscious	身体意识
javdb	車庫	車庫
javdb	Garage	車庫
javdb	車掌小姐	车掌小姐
javdb	Bus Guide	车掌小姐
javdb	車站性交	車站性交
javdb	Ekiben sex	車站性交
javdb	軍事	軍事
javdb	Military	軍事
javdb	輔助自慰	輔助自慰
javdb	Assisted masturbation	輔助自慰
javdb	輪姦	轮奸
javdb	Group Sex	轮奸
javdb	辣妹	女生
javdb	Gal	女生
javdb	Gyaru	辣妹
javdb	辦公室	辦公室
javdb	Office	辦公室
javdb	迷你裙	迷你裙
javdb	Mini Skirt	迷你裙
javdb	Mini Skirt Skirt	迷你裙
javdb	迷你裙警察	迷你裙警察
javdb	Mini Skirt Police	迷你裙警察
javdb	連褲襪	连裤袜
javdb	Pantyhose	连裤袜
javdb	Black pantyhose	连裤袜
javdb	週排名第一的作品	週排名第一的作品
javdb	★ week No. 1 Winning Movies	週排名第一的作品
javdb	遊戲	遊戲
javdb	Game	遊戲
javdb	運動	运动
javdb	Sport	运动
javdb	Sports	運動
javdb	運動健身	運動健身
javdb	運動短褲	运动短裤
javdb	Bloomers	运动短裤
javdb	運動裝	運動裝
javdb	Bloomers, physical education clothes	運動裝
javdb	酒吧	酒吧
javdb	Bar	酒吧
javdb	酒店房間	酒店房間
javdb	Hotel Room	酒店房間
javdb	醫生	醫生
javdb	Doctor	醫生
javdb	醫生/護士	醫生/護士
javdb	Doctor/Nurse	醫生/護士
javdb	醫院	醫院
javdb	Hospital	醫院
javdb	重印版	重制版
javdb	Reprinted Edition	重制版
javdb	金發	金發
javdb	Blonde hair	金發
javdb	金髮	金髮
javdb	Blonde	金髮
javdb	陰毛	陰毛
javdb	Hairy Pussy	陰毛
javdb	雙性人	双性人
javdb	Futanari	双性人
javdb	雙插	雙插
javdb	雪白皮膚	雪白皮膚
javdb	Beautiful Skin	雪白皮膚
javdb	Pale Skin	雪白皮膚
javdb	電動馬鞍	電動馬鞍
javdb	Sybian	電動馬鞍
javdb	電車痴漢	電車痴漢
javdb	Molester by train	電車痴漢
javdb	露出	露出
javdb	Exposure	露出
javdb	Exposed outdoors	露出
javdb	靴子	靴子
javdb	boots	靴子
javdb	韓國	韩国
javdb	Korean	韩国
javdb	顏射	颜射
javdb	Facials	颜射
javdb	Facial	颜射
javdb	顏面騎乘	顏面騎乘
javdb	Facesitting	顏面騎乘
javdb	Face Sitting	顏面騎乘
javdb	飛特族	飞特族
javdb	Freeter	飞特族
javdb	食糞	食粪
javdb	Coprophagy	食粪
javdb	飲尿	饮尿
javdb	Piss Drinking	饮尿
javdb	養女	養女
javdb	Adopted daughter	養女
javdb	養尊處優	養尊處優
javdb	Pampering	養尊處優
javdb	餐廳	餐廳
javdb	Restaurant	餐廳
javdb	首次亮相	首次亮相
javdb	Debut Production	首次亮相
javdb	First appearance	首次亮相
javdb	騎乗位	骑乘位
javdb	騎乘位	騎乘位
javdb	Riding	騎乘位
javdb	騙色	騙色
javdb	Cheating	騙色
javdb	體育Cosplay	體育Cosplay
javdb	Sports Cosplay	體育Cosplay
javdb	高中女生	高中女生
javdb	School Girls	高中女生
javdb	高挑	高
javdb	Tall	高
javdb	高挑身材	高挑身材
javdb	Tall girl	高挑身材
javdb	高跟鞋	高跟鞋
javdb	High heels	高跟鞋
javdb	High heel	高跟鞋
javdb	Heels	高跟鞋
javdb	魔鬼系	魔鬼系
javdb	Evil	魔鬼系
javdb	鴨嘴	鸭嘴
javdb	Speculum	鸭嘴
javdb	黑人演員	黑人演员
javdb	Black Actor	黑人演员
javdb	黑人美女	黑人美女
javdb	Ebony	黑人美女
javdb	黑白配	黑白配
javdb	BlackNWhite	黑白配
javdb	黑髮	黑髮
javdb	Black Hair	黑髮
javdb	鼻鉤	鼻鉤
javdb	Nose hook	鼻鉤
javdb	龜甲捆綁	龟甲捆绑
javdb	Tied turtle	龟甲捆绑
`;
