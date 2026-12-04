include $(TOPDIR)/rules.mk

PKG_VERSION:=1.0.0
PKG_RELEASE:=10
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)

LUCI_NAME:=luci-app-dante
LUCI_TITLE:=LuCI support for Dante SOCKS5 multi-instance service
LUCI_DESCRIPTION:=Manage Dante SOCKS proxy instances
LUCI_DEPENDS:=+luci-base +sockd
LUCI_PKGARCH:=all

PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=ChenWen

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
