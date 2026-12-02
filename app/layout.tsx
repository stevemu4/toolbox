import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Instagram 照片下载 · 轻工具",
  description: "粘贴 Instagram 帖子链接，选择照片，按顺序打包保存。",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">{children}</body>
    </html>
  );
}
