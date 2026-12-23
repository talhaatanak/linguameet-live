# LinguaMeet

Gerçek zamanlı, tarayıcı tabanlı grup görüşmesi ve katılımcı başına dil seçilebilen altyazı uygulaması.

## Çalıştırma

1. Node.js 18 veya üstünü yükleyin.
2. Proje klasöründe `npm install` ve ardından `npm start` çalıştırın.
3. `http://localhost:3000` adresini Chrome veya Edge'de açın.
4. Yeni oda için **Yeni oda oluştur** seçeneğini kullanın ve kodu/davet linkini paylaşın. Diğer katılımcılar **Kodla odaya katıl** seçeneğine basıp bu kodu yazabilir; davet linki kodu otomatik doldurur.
5. Konuşacağınız dili seçin, görüşmeye katılın ve **Altyazı algıla** düğmesine basın. Her katılımcı kendi hedef dilini seçebilir; katıldıktan sonra üstteki **Davet et** düğmesiyle odayı tekrar paylaşabilirsiniz.

## Ücretsiz HTTPS dağıtımı

GitHub Pages Node.js/Socket.IO sunucusunu çalıştırmadığı için bu uygulama doğrudan GitHub Pages'te barındırılamaz. Depodaki `render.yaml`, Render ücretsiz web servisi dağıtımını tanımlar:

1. Projeyi GitHub'da bir depoya gönderin.
2. Render'da **New > Blueprint** seçip depoyu bağlayın; `render.yaml` içindeki servisi ücretsiz planda oluşturun.
3. Servis açıldığında Render'ın atadığı HTTPS adresini katılımcılarla paylaşın. Önerilen servis adı `linguameet-live`; `linguameet-live.onrender.com` adresi yalnızca Render bu adı kullanılabilir bulursa atanır.

Render ücretsiz servisleri boşta kalınca uykuya geçebilir ve ilk istek gecikebilir. GitHub deposu herkese açık olsa bile Render'da ayrıca hesabınızı bağlamanız gerekir. Ücretsiz `.onrender.com` alt alan adı kullanılır; özel `.dev` gibi alan adları ayrıca satın alınır.

## Gerçek zamanlı bileşenler

- Ses ve video, Socket.IO sinyalleşmesiyle kurulan WebRTC eşler arası bağlantılarından aktarılır.
- Konuşma tanıma `SpeechRecognition` / `webkitSpeechRecognition` tarayıcı API'sini kullanır. Ağ kopmalarında yeni tanıma oturumu artan beklemeyle tekrar başlatılır; ara konuşma metni ekranda gösterilir. Kullanılabilirlik ve tanıma kalitesi tarayıcıya ve dile göre değişir; güncel Chrome/Edge önerilir. VS Code'un gömülü Electron önizlemesi tanıma servisine bağlanamayabilir; bu durumda `http://localhost:3000` adresini Edge/Chrome'un kendi penceresinde açın.
- Tanınan son konuşma parçaları sunucuya gönderilir ve her katılımcının hedef diline ayrı çevrilir.
- Varsayılan çeviri sağlayıcısı MyMemory'nin herkese açık API'sidir; ücretsiz kullanımın kota ve kullanılabilirlik sınırları vardır. Sunucudaki kota aşılırsa altyazı, katılımcının tarayıcısından çevrilmeyi dener. Gerçek kullanıcı verileri için kurumsal/özel bir çeviri servisi veya kendi barındırdığınız LibreTranslate sunucusunu yapılandırın.

## İsteğe bağlı yapılandırma

Ortam değişkenleri:

- `PORT`: HTTP portu (varsayılan `3000`)
- `TRANSLATE_URL`: LibreTranslate uyumlu servis taban URL'si. Ayarlanırsa `/translate` POST uç noktası kullanılır.
- `TRANSLATE_API_KEY`: Çeviri sağlayıcınızın API anahtarı (gerekliyse).
- `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`: Farklı ağlarda WebRTC bağlantı oranını artırmak için TURN sunucusu. Birden fazla TURN URL'sini virgülle ayırın.

Örnek PowerShell başlatma:

```powershell
$env:TRANSLATE_URL = "https://çeviri-sunucunuz"
$env:TRANSLATE_API_KEY = "anahtarınız"
npm start
```

HTTPS veya localhost dışında mikrofon/kamera erişimi tarayıcı tarafından engellenebilir. STUN tek başına her ağda bağlantı garantilemez; üretim dağıtımında TURN, TLS, kimlik doğrulama ve sağlayıcı gizlilik koşullarının yapılandırılması gerekir. Görüşme kodu/linkine sahip herkes odaya katılabilir.
