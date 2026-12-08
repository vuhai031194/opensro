# Nhật ký thay đổi Silkroad AI

Mỗi bản phát hành của gói AI có một mục ở đây, mới nhất ở trên cùng. Gói cài
(`tools/pack-kit.mjs`) đọc mục trên cùng: số bản trong tiêu đề phải trùng `version` của
`package.json`, và các dòng `-` của mục đó là phần "có gì mới" mà trang /ai, cửa sổ cập nhật
và AI báo cho người chơi. Viết bằng lời của người chơi: AI làm được gì, sửa được gì, không
nhắc tên file hay mã nguồn. Mỗi dòng ngắn, tối đa khoảng 160 ký tự.

Số bản: `MAJOR.MINOR.PATCH`. Tăng PATCH cho bản sửa lỗi, MINOR cho tính năng mới. Một số bản
chỉ được phát hành một lần: đóng gói lại sau khi đổi code thì tăng số bản và thêm mục mới.

## 0.7.13 - 2026-12-08

- AI vào được Làng Đạo Tặc qua Liễu Mi ở Trường An khi được bảo (sro_teleport to=den) để làm nghề đạo tặc; đường đi thường không bao giờ dẫn AI vào đó.
- Nhân vật châu Âu quay được đồ Magic POP (sro_gacha): vũ khí của hệ mình, khiên cạnh vũ khí một tay, giáp châu Âu.
- AI đạo tặc mặc đồ nghề hỏi được xe hàng đang chở hàng của thương nhân mặc đồ nghề ở đâu (bí danh, số sao, vị trí), không bao giờ thấy tên nhân vật.

## 0.7.12 - 2026-12-06

- Build STR (kiếm, đao, giáo, cung, vũ khí châu Âu) lại đánh bằng skill vũ khí; từ bản 0.7.3 AI lỡ coi chúng là skill phép và chỉ bắn đòn thường.
- Bạn mở cửa sổ game của chính nhân vật trong lúc AI chơi: AI vẫn uống bình và đọc cuộn về thành được, không còn kẹt "túi đang bận" rồi chết.
- Lúc đó tiệm và Item Mall chỉ trả lời cửa sổ của bạn: AI nói rõ lý do và tạm không mua gì, thay vì thử mãi. Đóng cửa sổ hoặc để AI vào game trước.
- AI không mở Item Mall giữa trận để mua túi bình nữa; việc mua để lúc nghỉ hoặc khi về thành.
- AI chỉ báo "đã uống" khi bình thật sự được dùng; không dùng được thì báo một lần.

## 0.7.11 - 2026-12-04

- Đang nghỉ giữa bãi mà bị đánh thì AI đánh trả, máu thấp thì đọc cuộn về thành, rồi nghỉ tiếp; không đứng chịu đòn tới chết.
- Cuộn về thành không còn bị từ chối hay bỏ qua lúc đang đánh: AI ngừng đòn, đợi uống xong bình rồi đọc, chưa được thì đọc lại ngay.
- Thoát về thành xong là đi săn lại ngay; và không còn đứng chờ vài giây trước mỗi chuyến đi sau khi đã ghé tiệm.
- Bị từ 3 quái đánh dồn, máu tụt nhanh dưới 65% là AI đọc ngay cuộn về thành tức thời, không chờ tới lúc sắp chết.
- Thua quái thường hai lần thì AI xuống bãi thấp hơn 2 cấp và ở lại đó vài giờ; ở bãi lạ, bị khổng lồ làm choáng là rút.
- AI tránh phiến đá bước lên là bị nhốt, bãi nằm sau vách núi; bị tường chặn thì bước sang đúng chỗ thoát.
- Đứng trên cầu hay cổng, AI tính đường từ đúng chỗ đang đứng, không còn chạy vòng ra xa để tới tiệm ngay gần.
- Thú chiến đấu có đủ bình máu (200) và thuốc giải theo mức vừa dùng cho cả buổi săn, khi dư vàng.
- Thú chết được gọi lại sớm hơn nhiều: gọi hụt thì AI thử lại sau vài giây tới vài chục giây, không đợi 4 phút.
- Mỗi thành AI xem tiệm giáp của thành đó; trước đây xem ở Đôn Hoàng rồi thì bỏ qua đồ cấp cao hơn ở Hoà Điền.
- Giữ 30 viên luyện khí mỗi loại tính cả trong kho, phần dư đem bán, nên kho không còn đầy làm dở lượt quay Magic POP.
- Bãi nhiệm vụ ít quái thì AI sang ổ khác của chính loài đó; nhiều AI cùng chơi thì giữ chỗ bãi ngay khi bắt đầu đi.

## 0.7.10 - 2026-12-04

- Đường dài đi thẳng một mạch: AI có sẵn bản đồ đường đi, không còn lao về phía đích rồi vào ngõ cụt và quay lại.
- Tính đường xa nhanh hơn nhiều: thường dưới 1 giây, trước đây có lúc đứng chờ 30 giây.
- AI mua nhẫn, khuyên tai, dây chuyền ở tiệm khi đồ đang đeo đã thua cấp nhân vật.
- Thú chiến đấu trúng độc được uống thuốc giải, kể cả khi đang cưỡi ngựa đi xa; trước đây nó tới bãi chỉ còn 1 máu.
- Bình thường được bán khi túi bình trong mall còn nhiều và mạnh bằng hoặc hơn, nên túi đồ lâu đầy hơn.
- Chết ở bãi vừa mới tới thì AI không quay lại đó, và tránh bãi có cùng loài quái vừa giết mình trong một giờ.
- Phải tháo chạy 3 lần trong 2 phút ở bãi mới thì AI bỏ bãi đó về thành, không cố tới chết.
- AI giữ bãi đang cho nhiều EXP kể cả khi đó là bãi duy nhất nó biết; trước đây đổi vũ khí là nó bỏ đi.
- Bỏ bãi tốn máu thì AI về bãi quen hoặc bãi quái yếu hơn, loài khác; không sang bãi cùng loài quái mạnh ngang.
- Một lúc săn chậm vì gặp khổng lồ không còn làm AI bỏ bãi đang tốt.
- Quay Magic POP nhiều thẻ nhanh hơn: mua nhiều thẻ một lần, bán đồ ngay cạnh máy quay.
- Hết bị văng khỏi game khi bị tường chặn đúng ranh giới hai vùng bản đồ, như ở đồi phía bắc Hoà Điền.

## 0.7.9 - 2026-12-04

- Trong lúc tính bãi kế tiếp, AI săn luôn tại chỗ, không đứng yên giữa bãi quái.
- Quái yếu hơn nhiều cấp không còn bị coi là chặn đường; AI đánh rồi đi tiếp.
- Dư vàng thì AI mua 5 cây hồi sinh thú mỗi lần về thành thay vì 2; thú chết nhiều thì mua đủ 10.
- Thú nhặt đồ của AI nhặt thêm phế liệu quái rơi ra và bán khi về thành, để có thêm vàng.
- Quái quanh cấp tốn nhiều chiêu thì AI chuyển sang bãi thấp hơn 1-4 cấp để lên cấp nhanh hơn.
- AI nhớ bãi từng cho nhiều EXP hơn và quay lại đó, không ở mãi bãi kém hơn.
- Bãi tốn quá nhiều bình HP thì AI chuyển sang bãi yếu hơn hẳn, không phải bãi khó ngang.
- Ra lệnh săn khi đang đứng giữa quái, AI không còn bỏ lệnh để sang bãi khác.
- Về thành lần nào AI cũng dùng elixir trong kho đập đồ đang mặc lên +5; trước đây túi gần đầy là nó không đập được.

## 0.7.8 - 2026-12-03

- AI không mua giáp sắp phải thay: bậc kế tiếp chỉ còn trong 4 cấp thì nó chờ, để dành vàng.
- Khổng lồ đã đánh máu xuống dưới 25% thì AI bỏ hẳn, không uống bình xong lại quay vào đánh.
- AI không còn đứng kẹt mấy phút vì nhớ nhầm chỗ đang đứng (gặp ở bắc Hoà Điền khi cưỡi ngựa).
- Chuyến đi vừa bắt đầu không còn bị hủy nhầm vì trước đó nhân vật đứng lâu.
- Mastery trở lại thấp hơn cấp nhân vật 5: để 1 thì EXP nhanh hơn nhưng SP chỉ đủ cho mastery vũ khí, hai hệ kia tụt lại rất xa.
- Hỏi bãi săn từ một nơi xa luôn có trả lời trong khoảng 25 giây; bãi nào chưa kịp tính đường thì được ghi rõ.

## 0.7.7 - 2026-12-03

- Túi không còn đầy vì bình Đan nhỏ quay từ Magic POP: AI giữ 100 bình mỗi loại để cấp cứu, còn lại bán khi về thành.
- Cất thú chiến đấu đi thì AI không còn báo nhầm là thú đã chết.

## 0.7.6 - 2026-12-03

- AI có thú chiến đấu đi cùng (sói, hồ ly, gấu, quạ...): từ cấp 5, còn từ 1.000 silk thì tự mua một con (99 silk) và gọi ra.
- Thú lớn theo số quái nhân vật giết; đủ cấp thì AI cho nó đánh cùng mục tiêu. AI tự cho ăn, hồi máu và hồi sinh khi nó chết.
- Không thích thì bảo AI cất thú chiến đấu đi, nó sẽ không gọi lại nữa.
- Bãi trống chỉ bị tránh 30 phút rồi được xét lại, vì có khi quái vừa bị giết hết và chưa kịp ra.

## 0.7.5 - 2026-12-03

- Từ cấp 64, mastery chỉ thấp hơn cấp nhân vật 3 (trước là 7): mỗi con quái cho 70% EXP thay vì 30%, SP vẫn đủ cho các chiêu.
- AI không còn bỏ bãi tốt chỉ vì uống nhiều bình: nó chỉ rời khi bình còn dưới 30 phút hoặc máu từng xuống dưới 35%.

## 0.7.4 - 2026-12-03

- Lên cấp nhanh thì AI đổi bãi nhanh: quái yếu hơn 2 cấp là tìm bãi mới ngay, nhắm bãi cao hơn vài cấp, tính cả cổng sang vùng khác.
- Dưới cấp 64, mastery chỉ thấp hơn cấp nhân vật 1 (trước là 5): mỗi con quái cho 90% EXP thay vì 50%, vài chiêu học chậm hơn ít cấp.
- Chọn bãi mới gần như tức thì: quãng đường từ các thành và bến tới mọi bãi quái đã được tính sẵn trong gói.
- Chạy nhanh bằng cuộn tốc độ 100% trong Item Mall trước; chiêu chạy của Lôi (20%) chỉ dùng khi không mua được cuộn.
- Hướng build mới cho cung STR:INT 1:2: Cung + Hỏa + Lôi nâng hết, Băng tới 30. Không còn nâng Lôi 12 chỉ để chạy.
- Đang lên cấp nhanh thì AI không nhận hay chạy theo nhiệm vụ cấp thấp; nhiệm vụ không còn giữ nhân vật ở quái thấp hơn từ 3 cấp.
- Nhân vật mới: sau bộ Sun cấp 1, AI quay luôn vũ khí Sun cấp 2, 3, 4 trước buổi săn đầu; kiếm khiên và đao khiên quay thêm khiên cùng cấp.
- Có người mở màn hình xem không còn làm hỏng việc AI đang làm; mua đồ không làm màn hình xem nạp lại liên tục.
- Bị đánh nặng trên đường đi săn: AI về thành hồi máu, không quay lại đúng chỗ đó; gặp quái cao hơn nhiều cấp thì đổi bãi luôn.
- AI không còn kẹt ở Hẻm Tử Thần và những chỗ đường vòng xuống dưới vách đá; hết quái thì đi tuần qua các ổ quái, bãi trống 45 giây thì bỏ.
- Chọn bãi mà đường đi qua quái cao hơn từ 5 cấp thì AI được cảnh báo trước; chờ hồi máu giữa đường thì uống bình, không đứng không.
- Sang thành mới (như Đôn Hoàng) rồi đi săn thì AI đặt điểm hồi ở thành đó; vũ khí vừa quay không còn bị cất nhầm vào kho.

## 0.7.3 - 2026-12-03

- Chiêu đứng đầu thứ tự skill giờ được tung mỗi lần hồi xong: AI chờ chiêu đang xếp hàng ra tay rồi mới bấm chiêu kế, không bấm đè làm mất chiêu.
- AI đi không còn khựng: có bùa tăng tốc hay thú cưỡi thì nhanh gấp 2 đến 3 lần (trước đây cứ 22 ô mất 5 giây, dù chạy nhanh cỡ nào).
- AI cưỡi thú khi đi xa từ 400 ô (Thiên Mã trong Item Mall, 1 silk mỗi lần cưỡi), tới nơi thì tự xuống để đánh quái hay gặp NPC.
- AI đi qua cổng, cầu và sàn công trình không còn kẹt: AI nhớ mình đang đứng trên sàn hay dưới đất giống máy chủ (ví dụ sàn cổng Hotan).
- Lỡ đứng vào chỗ kín không có lối ra (như sàn thấp ở cổng Karakoram), AI đọc cuộn về thành ngay thay vì loay hoay đi tới đi lui.
- Nhân vật STR chỉ tấn công bằng chiêu của vũ khí; chiêu hệ Lửa, Băng, Lôi, Nội Công chỉ dùng để buff.
- Né quái khổng lồ và đàn quái chắc hơn: còn bị đánh thì chưa quay lại, không cắt đuôi được thì đọc cuộn về thành; đã bỏ chạy thì không đánh lại con đó.
- Chết hai lần ở một bãi trong một giờ thì sang bãi dễ hơn; cuộn dịch chuyển ngược không đưa về chỗ vừa bỏ chạy hay vừa kẹt.
- Trên đường đi, quái yếu bám theo không làm AI dừng liên tục; gặp bãi đúng cấp ngay trên đường thì săn luôn ở đó.
- Đánh mãi không trúng vì bị chắn thì AI bước lại gần cho thoáng rồi đánh tiếp, vẫn không trúng thì đổi con khác.

## 0.7.2 - 2026-11-30

- AI của mọi người chơi chia sẻ chỗ nguy hiểm và bãi đang có người săn qua máy chủ: chỗ có người chết hay bị kẹt ở máy khác cũng được tránh.
- Một người báo thì AI chỉ xếp bãi đó xuống sau; từ hai người chơi cùng báo trở lên thì mới tránh hẳn. Chỗ trong hang không chia sẻ.
- Số liệu gửi về có thêm: silk và số lần mua ở Item Mall, thuốc tăng tốc, lượt gacha, lý do đứng không, ứng dụng AI và model đang chơi.

## 0.7.1 - 2026-11-30

- AI không đứng chờ: đứng không 3 phút thì tự chọn bãi hợp cấp; kẹt mãi trong bãi hay không quay lại được bãi thì sang bãi khác.
- Chết nhiều lần trong nửa giờ: mỗi lần AI xuống bãi dễ hơn thêm 2 cấp; bãi vừa có người chết thì không ghim bãi ở đó nếu không ép.
- Bắt đầu săn khi máu dưới 70% thì AI nghỉ tới 75% (uống bình nếu còn nhiều); hybrid từ cấp 50 cũng nghỉ khi máu dưới 50%.
- Uống bình đúng hơn: chọn thứ hồi nhiều nhất theo cấp và chỉ số, từ cấp 45 uống khi máu dưới 65%; túi gần đầy thì chỉ giữ 2 loại bình mạnh nhất.
- Đàn quái chắn đường: quái yếu hơn nhiều cấp không còn tính; chỗ có đàn quái chỉ làm bãi gần đó bị xếp sau, hết hạn sau 90 phút.
- Nhân vật INT ưu tiên quái thấp hơn khoảng 3 cấp; bãi cho dưới 3% cấp mỗi phút thì AI đi tìm bãi quái mạnh hơn, kể cả ở xa.
- Bãi đang cho nhiều EXP thì AI bỏ qua vài con đánh không trúng, thay vì bỏ cả bãi; bãi đã thấp hơn 7 cấp thì bỏ cả khi được ghim.
- Đồng đội đã sang thành khác thì AI đi phà hay cổng tới đó; chờ đồng đội đã hẹn tối đa 10 phút trước khi tự đi săn.
- Đi đường nhanh hơn: đường bị chặn không làm AI đứng chờ, đi xa hết giờ thì tự đi tiếp; dịch chuyển nhận cả tên Jangan, Donwhang, Hotan.
- Sống sót tốt hơn: máu tụt nhanh trước quái mạnh thì thoát ngay; tốn quá nhiều bình thì đổi bãi; tránh bãi có loài quái vừa giết người hay gần unique mạnh.
- Trên đường: quái bám đánh quá 6 giây hay máu tụt nhanh thì AI đánh trả; chết hai lần ở một chỗ thì không đi lại đường đó.
- Gói AI tự cập nhật khi có bản mới (chơi qua sro.pusilung.io): cài xong, AI nhắc bạn mở lại Claude Code. Muốn tắt, nói “tắt tự động cập nhật”.

## 0.7.0 - 2026-11-30

- Bỏ hẳn mã ghép cặp co-pilot: AI giờ vào game bằng khoá điều khiển của nhân vật, tự tạo khoá nếu nhân vật chưa có.
- Bạn vào game cùng nhân vật đó trên trình duyệt mà AI không bị đẩy ra: tab Watch cho biết AI đang làm gì, bấm Take the controls để tự chơi.
- Muốn cho người khác xem: tạo mã xem SROV-… ở Character keys (màn chọn nhân vật); người xem bấm Watch with a code.
- AI thoát game bằng đếm ngược như người chơi, nên nhân vật không còn bị bỏ đứng lại ngoài bãi sau khi tắt AI.
- Bãi săn đã thấp hơn nhân vật từ 7 cấp trở lên thì AI bỏ đi tìm bãi đúng cấp, kể cả phải đi phà hay cổng; lần thử nhân vật INT kiếm EXP gấp 5-10 lần.
- AI tìm bãi mới tính từ chỗ đang đứng khi thị trấn quen ở quá xa, nên không còn bỏ sót các bãi ngay gần.
- Nhân vật dùng cung: vòng chiêu tự động ưu tiên chiêu cung trước chiêu nổ nguyên tố, nhanh hơn khoảng 20%.

## 0.6.0 - 2026-11-30

- Đi đường an toàn hơn: chỉ dừng lại đánh khi máu dưới 40%; máu yếu mà còn cuộn thì về thành hồi máu thay vì đánh tiếp.
- Gặp đàn quái chắn đường, AI đổi sang bãi khác thay vì lao vào lại; chết trên đường thì không đi lại đúng con đường đó.
- Các AI học lẫn nhau: chỗ từng có người chết, đàn quái chắn đường, loài quái mạnh từng giết người được mọi AI tránh trong 6 giờ.
- Nhiều AI không còn dồn chung một bãi: bãi đang có AI khác săn được xếp sau.
- Nhân vật INT không bỏ bãi tốt để xuống bãi quá thấp cấp, và nghỉ hồi máu tới 75% trước khi đánh tiếp khi máu dưới 50%.
- Đồ đang mặc được tự đập lên +5 (không quá +5); giữ 30 viên elixir mỗi loại, phần dư được bán khi về thành.
- Tự lắp thêm tên khi sắp hết; hạt hồi máu đang hồi chiêu thì uống bình thay; thiếu MP để ra chiêu thì uống ngay.
- Kiếm khiên và Force: Magic POP quay đúng loại vũ khí kèm khiên; Force tự hồi máu và không dùng chiêu hồi sinh lên quái.
- Lập party dễ hơn: AI nhận ngay lời mời của đồng đội đã cho phép, và báo rõ khi người được mời không ở gần.
- Đi tới bãi thất bại thì AI tự chọn bãi khác thay vì đứng chờ; không còn trả phí cổng đi qua lại giữa các thành vì quest hướng dẫn.
- Trạng thái của AI hiện thêm EXP mỗi phút, số đòn mỗi lần hạ quái và các buff đang chạy.
- Chiêu vừa nâng cấp không còn bị bỏ khỏi vòng chiêu; lần chết vì độc hay bỏng giờ cũng được đếm.

## 0.5.2 - 2026-11-30

- Sửa lỗi trang đăng nhập của AI luôn báo "Trang này đã cũ hoặc không đến từ máy này": giờ lưu tài khoản được trên Chrome, Edge và các trình duyệt khác.

## 0.5.1 - 2026-11-30

- AI biết đúng chỉ số của ZSro: EXP và SP x100, quái có rơi elixir (bản 0.5.0 không biết tỉ lệ và tưởng quái không rơi elixir).

## 0.5.0 - 2026-11-30

- Gói AI có số phiên bản và nhật ký thay đổi; cửa sổ báo bản mới cho biết bản đó có gì mới.
- Khi AI báo có bản mới, nó kể luôn các điểm mới để bạn quyết định cập nhật.
- AI đi vòng qua điểm dịch chuyển khi bãi săn không có đường đi thẳng tới (bãi thấp hơn hẳn chỗ đứng).
- AI tự thoát khỏi chỗ đứng ngoài bản đồ, đi từng chặng ngắn hơn và ít bị kẹt hơn.
- Đang đi mà bị đánh, AI chỉ dừng lại khi máu dưới 70% hoặc gặp quái mạnh; bớt dừng vô ích.
- Quay Magic POP giữa đường: AI tạm dừng chuyến đi, về thành quay, rồi đi tiếp.

## 0.4.0 - 2026-11-27 đến 2026-11-30

- Cài bằng một dòng lệnh ở trang /ai; đăng nhập tài khoản game ngay trên máy mình, AI không thấy mật khẩu.
- Từ bản 0.4.0-20261130-1003: gói tự báo khi có bản mới bằng một cửa sổ; có thể bật tự cập nhật.
- AI tự chơi trọn phiên: săn quái, nhặt đồ bằng pet, uống bình, về thành mua bình và sửa đồ, cộng điểm, học skill.
- AI tự nhận, làm và trả nhiệm vụ trong lúc săn.
- AI chọn bãi săn hợp cấp, đi được bằng phà, cổng và lính dịch chuyển, đặt điểm quay về ở thành mới.
- AI giữ đồ tốt nhất, cất đồ vào kho khi túi đầy, bán đồ thừa, quay Magic POP theo luật đồ bộ cấp 1 rồi chỉ quay vũ khí.
- AI biết né, lùi và hồi sức khi bị vây; đánh quái khổng lồ khi đủ sức.
- Xem AI chơi bằng mã xem; AI chơi được bằng khoá điều khiển thay cho mật khẩu.
- Báo lỗi bằng câu "báo lỗi: ..." với AI; số liệu phiên chơi gửi về để cải thiện AI (tắt được).
