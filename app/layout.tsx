import type { Metadata, Viewport } from "next";
import { Gothic_A1 } from "next/font/google";
import "./globals.css";

// 한글 글꼴이라 파일이 많아 미리 받지 않는다 (쓰는 글자만 그때 받음)
const gothic = Gothic_A1({
  weight: ["400", "700", "900"],
  subsets: ["latin"],
  preload: false,
  display: "swap",
  variable: "--font-gothic",
});

export const metadata: Metadata = {
  title: "비 덜 맞는 길",
  description: "비 오는 날, 최단 경로와 덜 젖는 경로를 나란히 비교하는 보행 길찾기 (노원구 상계동)",
};

export const viewport: Viewport = {
  themeColor: "#fbfbf9",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className={gothic.variable}>
      <body>{children}</body>
    </html>
  );
}
