include $(TOPDIR)/rules.mk

PKG_VERSION:=1.4.12
PKG_RELEASE:=
PKG_PO_VERSION:=$(PKG_VERSION)

LUCI_NAME:=luci-app-dante
LUCI_TITLE:=LuCI support for Dante SOCKS5 multi-instance service
LUCI_DESCRIPTION:=Manage Dante SOCKS proxy instances
# The traffic worker checks uloop at startup so missing feeds do not block Dante installation.
LUCI_DEPENDS:=+luci-base +sockd +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci
LUCI_PKGARCH:=all

PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=ChenWen

# LuCI caches view scripts by URL. Publish a new filename with each release.
DANTE_VIEW:=settings-v$(subst .,-,$(PKG_VERSION))
DANTE_TRAFFIC_VIEW:=traffic-v$(subst .,-,$(PKG_VERSION))

define Build/Prepare/luci-app-dante
	chmod +x $(PKG_BUILD_DIR)/root/usr/libexec/rpcd/dante-accounts
	chmod +x $(PKG_BUILD_DIR)/root/usr/libexec/rpcd/dante-traffic
	mv $(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/dante/settings.js \
		$(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/dante/$(DANTE_VIEW).js
	mv $(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/dante/traffic.js \
		$(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/dante/$(DANTE_TRAFFIC_VIEW).js
	$(SED) 's|view.dante.traffic as traffic|view.dante.$(DANTE_TRAFFIC_VIEW) as traffic|' \
		$(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/dante/$(DANTE_VIEW).js
	$(SED) 's|"dante/settings"|"dante/$(DANTE_VIEW)"|' \
		$(PKG_BUILD_DIR)/root/usr/share/luci/menu.d/luci-app-dante.json
endef

define Package/luci-app-dante/preinst
#!/bin/sh
set -e

# Older packages owned /etc/config/dante and may remove it during upgrade.
config="$${IPKG_INSTROOT}/etc/config/dante"
if [ -f "$$config" ]; then
	(
		backup="$$(mktemp "$$config.upgrade-backup.XXXXXX")" || exit 1
		trap 'rm -f "$$backup"' EXIT
		cp -p "$$config" "$$backup" && mv -f "$$backup" "$$config.upgrade-backup"
	)
fi

[ -z "$${IPKG_INSTROOT}" ] && command -v apk >/dev/null 2>&1 || exit 0

# Move old program files out of APK's protected paths before it unpacks.
# Also move stale .apk-new files, since OpenWrt runs files in uci-defaults at boot.
scripts=
for path in /etc/init.d/dante /etc/init.d/dante-traffic /etc/uci-defaults/90-dante; do
	if owner="$$(apk info --who-owns "$$path" 2>/dev/null)"; then
		case "$$owner" in
			"$$path is owned by luci-app-dante-"[0-9]*) ;;
			*) echo "luci-app-dante: Leaving $$path in place (owned by another package)." >&2; continue ;;
		esac
	fi
	for file in "$$path" "$$path.apk-new"; do
		if [ -f "$$file" ] || [ -L "$$file" ]; then
			scripts="$$scripts $$file"
		fi
	done
done
[ -n "$$scripts" ] || exit 0

backup_dir="$$(mktemp -d /etc/dante-script-backup.XXXXXX)"
for file in $$scripts; do
	if ! mv "$$file" "$$backup_dir/$${file##*/}"; then
		for original in $$scripts; do
			saved="$$backup_dir/$${original##*/}"
			if [ -e "$$saved" ] || [ -L "$$saved" ]; then
				mv "$$saved" "$$original" || :
			fi
		done
		exit 1
	fi
done
echo "luci-app-dante: Previous scripts backed up in $$backup_dir."
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
