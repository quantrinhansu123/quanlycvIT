import type { NextConfig } from "next";

const cloudinaryCloudName = process.env.CLOUDINARY_CLOUD_NAME;

// Tài khoản Cloudinary cũ vẫn còn ảnh đại diện trong dữ liệu; cho phép cả hai
// để next/image không làm sập trang khi gặp URL cũ.
const cloudinaryCloudNames = Array.from(
  new Set([cloudinaryCloudName, "ndnaevkf", "deyeh3h7o"].filter((name): name is string => Boolean(name)))
);

const nextConfig: NextConfig = {
  images: {
    // AVIF nhỏ hơn WebP nhưng mã hóa chậm hơn, nên đặt sau WebP để Next ưu tiên WebP.
    formats: ["image/webp", "image/avif"],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cdn.vietqr.io",
        pathname: "/img/**",
      },
      // Chỉ chấp nhận ảnh được upload vào đúng Cloudinary account của ứng dụng.
      ...cloudinaryCloudNames.map((name) => ({
        protocol: "https" as const,
        hostname: "res.cloudinary.com",
        pathname: `/${name}/image/upload/**`,
      })),
    ],
  },
  experimental: {
    // lucide-react đã được Next tối ưu mặc định; khai báo tường minh cùng pdfmake
    // để giữ hành vi rõ ràng khi nâng cấp Next.
    optimizePackageImports: ["lucide-react", "pdfmake"],
  },
};

export default nextConfig;
