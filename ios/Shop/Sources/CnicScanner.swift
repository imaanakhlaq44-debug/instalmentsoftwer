import AVFoundation
import UIKit
import Vision
import VisionKit

/// Reads the front of a CNIC with Apple's on-device text recognition. The
/// document camera finds and flattens the card; if this iPhone cannot run it,
/// the ordinary camera takes one photo instead. The photo is never kept.
final class CnicScanner: NSObject {
    private weak var presenter: UIViewController?
    private var reply: ((String) -> Void)?

    init(presenter: UIViewController) {
        self.presenter = presenter
    }

    var busy: Bool { reply != nil }

    func start(_ reply: @escaping (String) -> Void) {
        guard self.reply == nil else { reply(#"{"ok":false,"reason":"busy"}"#); return }
        self.reply = reply
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            open()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async { granted ? self.open() : self.finish(#"{"ok":false,"reason":"permission"}"#) }
            }
        default:
            finish(#"{"ok":false,"reason":"permission"}"#)
        }
    }

    private func open() {
        guard let presenter else { finish(#"{"ok":false,"reason":"camera"}"#); return }
        if VNDocumentCameraViewController.isSupported {
            let camera = VNDocumentCameraViewController()
            camera.delegate = self
            presenter.present(camera, animated: true)
        } else if UIImagePickerController.isSourceTypeAvailable(.camera) {
            let picker = UIImagePickerController()
            picker.sourceType = .camera
            picker.delegate = self
            presenter.present(picker, animated: true)
        } else {
            finish(#"{"ok":false,"reason":"camera"}"#)
        }
    }

    private func read(_ image: UIImage) {
        DispatchQueue.global(qos: .userInitiated).async {
            let card = CnicScanner.recognise(image)
            let json = card.flatMap { $0.cnic != nil || $0.name != nil ? $0.json : nil } ?? #"{"ok":false,"reason":"unreadable"}"#
            DispatchQueue.main.async { self.finish(json) }
        }
    }

    private func finish(_ json: String) {
        let answer = reply
        reply = nil
        answer?(json)
    }

    /// Tries the photo as taken, then turned, and keeps the turn that read the most.
    static func recognise(_ image: UIImage) -> CnicCard? {
        guard let cgImage = image.cgImage else { return nil }
        let base = CGImagePropertyOrientation(image.imageOrientation)
        var best: CnicCard?
        for orientation in [base, .right, .left, .up, .down] {
            let card = CnicCardReader.read(lines(cgImage, orientation))
            if best == nil || score(card) > score(best!) { best = card }
            if let best, best.cnic != nil, best.name != nil { break }
        }
        return best
    }

    private static func score(_ card: CnicCard) -> Int {
        [card.cnic != nil, card.name != nil, card.fatherName != nil, card.dateOfBirth != nil].filter { $0 }.count
    }

    private static func lines(_ image: CGImage, _ orientation: CGImagePropertyOrientation) -> [OcrLine] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["en-US"]
        request.usesLanguageCorrection = false
        let handler = VNImageRequestHandler(cgImage: image, orientation: orientation, options: [:])
        guard (try? handler.perform([request])) != nil, let results = request.results else { return [] }
        // Vision boxes are 0…1 with the origin at the bottom left; the reader wants
        // pixel-like boxes with the origin at the top left.
        // A sideways orientation swaps the width and height Vision measured against.
        let turned: Set<CGImagePropertyOrientation> = [.left, .right, .leftMirrored, .rightMirrored]
        let width = Double(turned.contains(orientation) ? image.height : image.width)
        let height = Double(turned.contains(orientation) ? image.width : image.height)
        return results.compactMap { observation in
            guard let text = observation.topCandidates(1).first?.string else { return nil }
            let box = observation.boundingBox
            return OcrLine(text: text,
                           left: Int(box.minX * width), top: Int((1 - box.maxY) * height),
                           right: Int(box.maxX * width), bottom: Int((1 - box.minY) * height))
        }
    }
}

extension CnicScanner: VNDocumentCameraViewControllerDelegate {
    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        let image = scan.pageCount > 0 ? scan.imageOfPage(at: 0) : nil
        controller.dismiss(animated: true)
        if let image { read(image) } else { finish(#"{"ok":false,"reason":"cancelled"}"#) }
    }

    func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        controller.dismiss(animated: true)
        finish(#"{"ok":false,"reason":"cancelled"}"#)
    }

    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
        controller.dismiss(animated: true)
        finish(#"{"ok":false,"reason":"camera"}"#)
    }
}

extension CnicScanner: UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        let image = info[.originalImage] as? UIImage
        picker.dismiss(animated: true)
        if let image { read(image) } else { finish(#"{"ok":false,"reason":"cancelled"}"#) }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        finish(#"{"ok":false,"reason":"cancelled"}"#)
    }
}

extension CGImagePropertyOrientation {
    init(_ orientation: UIImage.Orientation) {
        switch orientation {
        case .up: self = .up
        case .down: self = .down
        case .left: self = .left
        case .right: self = .right
        case .upMirrored: self = .upMirrored
        case .downMirrored: self = .downMirrored
        case .leftMirrored: self = .leftMirrored
        case .rightMirrored: self = .rightMirrored
        @unknown default: self = .up
        }
    }
}
