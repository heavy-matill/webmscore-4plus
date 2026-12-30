#pragma once

#include "global/serialization/zipwriter.h"
#include "global/serialization/xmlstreamwriter.h"

static bool supportedMscXmlPath(const std::string& path)
{
    if (path.empty() || path.front() == '/' || path.find('\\') != std::string::npos
        || path.find(':') != std::string::npos || path.find("..") != std::string::npos
        || !muse::UtfCodec::isValidUtf8(path)
        || std::any_of(path.begin(), path.end(), [](unsigned char ch) { return ch < 0x20; })) return false;
    const auto endsWith = [&](const char* suffix) {
        const std::string ext(suffix);
        return path.size() > ext.size() && path.compare(path.size() - ext.size(), ext.size(), ext) == 0;
    };
    return endsWith(".mscx") || endsWith(".mss") || endsWith(".json");
}

static bool rootMscxPath(const std::string& path)
{
    return path.find('/') == std::string::npos && path.size() > 5
           && path.compare(path.size() - 5, 5, ".mscx") == 0;
}

static bool mscXmlBundleToZip(const muse::ByteArray& input, muse::ByteArray& output,
                              bool& isBundle, std::string& error)
{
    isBundle = false;
    muse::XmlStreamReader xml(input);
    if (!xml.readNextStartElement() || xml.name() != "files") return true;
    isBundle = true;
    std::vector<std::pair<std::string, muse::ByteArray>> files;
    std::set<std::string> paths;
    size_t scores = 0;
    while (xml.readNextStartElement()) {
        if (xml.name() != "file" || !xml.hasAttribute("name")) {
            error = "invalid MSCX container entry";
            return false;
        }
        const auto path = xml.attribute("name").toStdString();
        if (!supportedMscXmlPath(path) || !paths.insert(path).second) {
            error = "unsupported or duplicate MSCX resource: " + path;
            return false;
        }
        if (rootMscxPath(path)) ++scores;
        muse::String content;
        bool closed = false;
        while (!xml.atEnd()) {
            const auto token = xml.readNext();
            if (token == muse::XmlStreamReader::Characters) {
                content += xml.text();
            } else if (token == muse::XmlStreamReader::EndElement) {
                closed = true;
                break;
            } else if (token == muse::XmlStreamReader::StartElement || token == muse::XmlStreamReader::DTD) {
                error = "invalid MSCX container file content";
                return false;
            }
        }
        if (!closed) {
            error = "invalid MSCX container file content";
            return false;
        }
        files.emplace_back(path, content.trimmed().toUtf8());
    }
    if (xml.error() != muse::XmlStreamReader::NoError || scores != 1) {
        error = "invalid MSCX container";
        return false;
    }
    muse::io::Buffer buffer(&output);
    if (!buffer.open(muse::io::IODevice::WriteOnly)) {
        error = "failed to create MSCZ container";
        return false;
    }
    muse::ZipWriter zip(&buffer);
    for (const auto& file : files) zip.addFile(file.first, file.second);
    zip.close();
    if (zip.hasError() || buffer.hasError() || output.empty()) {
        error = "failed to write MSCZ container";
        return false;
    }
    return true;
}

static bool mscZipToXmlBundle(uint8_t* data, size_t size, std::vector<uint8_t>& output, std::string& error)
{
    muse::io::Buffer buffer(data, size);
    if (!buffer.open(muse::io::IODevice::ReadOnly)) {
        error = "failed to inspect MSCZ resources";
        return false;
    }
    muse::ZipReader zip(&buffer);
    std::set<std::string> paths;
    size_t scores = 0;
    std::string result = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<files>\n";
    for (const auto& entry : zip.fileInfoList()) {
        if (entry.isDir) continue;
        const auto path = entry.filePath.toStdString();
        if (!entry.isFile || !paths.insert(path).second) {
            error = "invalid or duplicate MSCZ resource: " + path;
            return false;
        }
        if (path == "META-INF/container.xml" || path == "Thumbnails/thumbnail.png") continue;
        if (!supportedMscXmlPath(path)) {
            error = "MSCX export cannot preserve MSCZ resource: " + path;
            return false;
        }
        if (rootMscxPath(path)) ++scores;
        const auto bytes = zip.fileData(path);
        if (zip.hasError() || bytes.size() != entry.size) {
            error = "failed to read MSCZ resource: " + path;
            return false;
        }
        std::string text;
        if (!bytes.empty()) text.assign(bytes.constChar(), bytes.size());
        if (!muse::UtfCodec::isValidUtf8(text) || text.find("]]>") != std::string::npos
            || std::any_of(text.begin(), text.end(), [](unsigned char ch) {
                return ch < 0x20 && ch != '\n' && ch != '\r' && ch != '\t';
            })) {
            error = "MSCX export cannot represent MSCZ resource: " + path;
            return false;
        }
        result += "<file name=\"" + muse::XmlStreamWriter::escapeString(path) + "\"><![CDATA["
                  + text + "]]></file>\n";
    }
    if (!zip.exists() || zip.hasError() || scores != 1) {
        error = "invalid MSCZ container";
        return false;
    }
    result += "</files>\n";
    output.assign(result.begin(), result.end());
    return true;
}
